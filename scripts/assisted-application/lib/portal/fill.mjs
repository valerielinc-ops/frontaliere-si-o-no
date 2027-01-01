import path from 'node:path';
import { asksHeldStatus, isNationalityField, isPermitField, nationalityLabelOf, nationalityOf } from '../../../../functions/src/lib/permitStatus.js';
import { addressQuestionTopic, isReferralSourceTopic, permitBooleanOptionLabel, pickReferralSourceOption, questionTopic } from './plan.mjs';
import { countryCodeOfLabel, formatPhoneForField, phoneCountryCode, phoneDialCode, phoneFieldRequiresDigitsOnly } from '../../../../functions/src/lib/phoneNormalization.js';
import { residenceCountryCode } from './residence-address.mjs';
import { isStudyFieldQuestion, studyFieldSearchKeys } from '../../../../functions/src/assistedApplicationPlatformDefaults.js';
import { dismissOptionalAutofill } from './optional-autofill.mjs';
import { beginChoiceObservation, choiceFailureEvidence } from './choice-evidence.mjs';
import { DEFAULT_METHOD, fillTextByMethod, selectNativeByMethod, setChoiceByMethod } from './field-methods.mjs';
import { needsFieldLimits, rememberUploadedPaths, uploadPathsFor } from './upload-files.mjs';

const isResidenceCountryField = (fieldOrLabel) => {
  const field = fieldOrLabel && typeof fieldOrLabel === 'object' ? fieldOrLabel : null;
  return addressQuestionTopic(field?.label ?? fieldOrLabel, field?.context, field) === 'residence_country';
};

export function residenceCountryOptionLabel(value, options = []) {
  const wanted = residenceCountryCode(value);
  if (!wanted) return '';
  const optionCode = (option) => {
    const label = String(option?.label ?? option ?? '').replace(/\s+/g, ' ').trim();
    return residenceCountryCode(label);
  };
  return options
    .map((option) => String(option?.label ?? option ?? '').replace(/\s+/g, ' ').trim())
    .find((label) => optionCode(label) === wanted) || '';
}

const isPhoneCountryField = (field) => questionTopic(field?.label, field?.context, field) === 'phone_country';

export function phoneCountryOptionLabel(value, options = []) {
  // The planner returns the displayed option label when the country control
  // has choices (for example «Italia»), while a free control may still pass
  // the canonical phone value. Resolve both forms before comparing options.
  const wanted = countryCodeOfLabel(value) || phoneCountryCode(value);
  if (!wanted) return '';
  return options
    .map((option) => String(option?.label ?? option ?? '').replace(/\s+/g, ' ').trim())
    .find((label) => countryCodeOfLabel(label) === wanted) || '';
}

const sameNormalized = (left, right) => {
  const a = normalizedChoice(left);
  const b = normalizedChoice(right);
  return a && b ? a === b : !a && !b;
};

/**
 * Detect a phone input whose country prefix is represented by a sibling
 * phone-country field. The extracted field snapshot is the source of truth:
 * matching form/section/context keeps a residence «Land» from changing the
 * formatting of an unrelated phone input.
 */
export function separatePhonePrefixMetadata(field, fields = [], value = '') {
  if (questionTopic(field?.label, field?.context, field) !== 'phone') return {};
  const index = fields.indexOf(field);
  const phoneCountryFields = fields
    .map((candidate, candidateIndex) => ({ candidate, candidateIndex }))
    .filter(({ candidate }) => questionTopic(candidate?.label, candidate?.context, candidate) === 'phone_country')
    .filter(({ candidate }) => candidate?.form === field?.form || candidate?.form == null || field?.form == null)
    .filter(({ candidate }) => !candidate?.section || !field?.section || sameNormalized(candidate.section, field.section));
  const hasSeparateControl = phoneCountryFields.some(({ candidate, candidateIndex }) => {
    const sameContext = candidate?.context && field?.context && sameNormalized(candidate.context, field.context);
    // Some ATSes omit sibling labels from one of the two extracted controls;
    // when that happens, only accept the nearby control in the same form.
    const nearby = index >= 0 && Math.abs(candidateIndex - index) <= 2;
    return sameContext || nearby;
  });
  if (!hasSeparateControl) return {};
  return {
    countryPrefix: phoneDialCode(value),
    separateCountryCode: true,
  };
}

/**
 * Deterministic filler of the portal runner. Techniques, no code taken, from
 * OfferOS (Apache-2.0, apps/extension/src/lib/autofill/dom-fill.ts, aria-driver.ts)
 * and career-ops' "Known ATS quirks" (MIT, modes/apply.md):
 *   - React inputs: `fill`, then verify the value registered; otherwise type
 *     real keystrokes (Workday ignores values set by script);
 *   - native selects by visible label; custom comboboxes by typing and
 *     picking the matching option (react-select re-renders on each key);
 *   - radios through the chosen option's own element;
 *   - elements are looked up again for every action by their `data-aa-id`
 *     (Workable re-renders break cached handles).
 */

import { extractFields } from './fields.mjs';

const TYPE_DELAY_MS = 25;
const ACTION_TIMEOUT_MS = 6000;
const UPLOAD_INPUT_TIMEOUT_MS = 30_000;
// How long a search box gets to list its matches after Enter: they come with a request.
const SUGGESTIONS_TIMEOUT_MS = 5000;
// A file sent as soon as it is chosen: how long it may travel, and how long nothing must be in flight.
const UPLOAD_SETTLE_MS = 45_000;
const UPLOAD_QUIET_MS = 700;
// Keep the widget's reference private and bound to the result of its selection.
const lbwpSelectionReceipts = new WeakMap();

/** A custom choice can expose a checked DOM property while its visible label is the event boundary. */
async function visibleChoiceLabelRequired(locator) {
  if (typeof locator?.evaluate !== 'function') return false;
  return locator.evaluate((element) => {
    const type = String(element?.getAttribute?.('type') || '').toLowerCase();
    if (!['checkbox', 'radio'].includes(type)) return false;
    const label = (element.id && document.querySelector(`label[for="${CSS.escape(element.id)}"]`)) || element.closest('label');
    if (!label) return false;
    const style = element.ownerDocument.defaultView.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)
      || style.opacity === '0' || rect.width <= 1 || rect.height <= 1;
  }, null, { timeout: 2000 }).catch(() => false);
}

/** Click a visible label as a person would; this is the fallback for custom controls, never a script click. */
async function clickChoiceLabel(locator, observation, attempt, fallbackError = new Error('choice_label_unavailable')) {
  if (typeof locator?.evaluate !== 'function') throw fallbackError;
  const marked = await locator.evaluate((element) => {
    const label = (element.id && document.querySelector(`label[for="${CSS.escape(element.id)}"]`)) || element.closest('label');
    label?.setAttribute('data-aa-label', 'choice');
    return Boolean(label);
  }, null, { timeout: 2000 }).catch(() => false);
  if (!marked) throw fallbackError;
  const label = locator.locator('xpath=ancestor::html[1]//label[@data-aa-label="choice"]').first();
  const hitObserver = observation && typeof label.evaluateHandle === 'function' ? await label.evaluateHandle(element => {
    const controller = new element.ownerDocument.defaultView.AbortController();
    element.addEventListener('click', event => {
      const tag = event.target?.tagName?.toLowerCase();
      element.setAttribute('data-aa-choice-hit', ['input', 'label', 'a', 'button', 'span', 'i'].includes(tag) ? tag : 'other');
    }, { once: true, passive: true, capture: true, signal: controller.signal });
    return controller;
  }, null, { timeout: 2000 }).catch(() => null) : null;
  try {
    await attempt('label', () => label.click({ timeout: ACTION_TIMEOUT_MS }));
  } finally {
    await hitObserver?.evaluate(controller => controller.abort()).catch(() => {});
    if (observation && typeof label.evaluate === 'function') observation.labelClickTag = await label.evaluate(element => {
      const tag = element.getAttribute('data-aa-choice-hit');
      element.removeAttribute('data-aa-choice-hit');
      return ['input', 'label', 'a', 'button', 'span', 'i', 'other'].includes(tag) ? tag : null;
    }, null, { timeout: 2000 }).catch(() => null);
    await hitObserver?.dispose().catch(() => {});
    await label.evaluate((element) => element.removeAttribute('data-aa-label')).catch(() => {});
  }
}

/**
 * Custom-styled radios and checkboxes hide the native input (Workday): use
 * the visible label first, then the native check and forced check. Never a
 * script click (career-ops, Lever: a programmatic click on a box pops an
 * hCaptcha challenge in the middle of the form).
 */
async function setChoice(locator, checked, { observation = null, kind = 'checkbox' } = {}) {
  const readChecked = () => locator.isChecked({ timeout: 2000 }).catch(() => null);
  const verifyChoice = async () => {
    const current = await readChecked();
    if (current !== checked) throw new Error('choice_not_registered');
  };
  let lastActionReturned = false;
  const attempt = async (method, action) => {
    if (observation) observation.method = method;
    lastActionReturned = false;
    try {
      await action();
      lastActionReturned = true;
      observation?.attempts.push({ method, outcome: 'returned' });
    } catch (error) {
      observation?.attempts.push({ method, outcome: 'threw' });
      throw error;
    }
  };
  if (await visibleChoiceLabelRequired(locator)) {
    const current = await locator.isChecked({ timeout: 2000 }).catch(() => !checked);
    if (current === checked) return;
    try {
      await clickChoiceLabel(locator, observation, attempt);
      await verifyChoice();
      return;
    } catch {
      if (lastActionReturned) {
        if (kind !== 'radio') throw new Error('choice_not_registered');
        // Some radio labels return before the native control registers a choice.
        // Only try the native path if the radio can be read and is still unchecked.
        const current = await readChecked();
        if (current === checked) return;
        if (current !== false) throw new Error('choice_not_registered');
      }
    }
  }
  try {
    await attempt('native', () => locator.setChecked(checked, { timeout: ACTION_TIMEOUT_MS }));
    await verifyChoice();
    return;
  } catch {
    if (lastActionReturned) throw new Error('choice_not_registered');
    try {
      await attempt('forced', () => locator.setChecked(checked, { force: true, timeout: ACTION_TIMEOUT_MS }));
      await verifyChoice();
      return;
    } catch (error) {
      if (lastActionReturned) throw new Error('choice_not_registered');
      const current = await locator.isChecked({ timeout: 2000 }).catch(() => !checked);
      if (current === checked) return;
      await clickChoiceLabel(locator, observation, attempt, error);
      await verifyChoice();
    }
  }
}

/** The text, shortened at a sentence end (else a word end) to fit `max` characters. */
export function fitToLength(text, max) {
  const value = String(text || '');
  if (!max || value.length <= max) return value;
  const cut = value.slice(0, max);
  // The last sentence end in the second half of the limit: never a half sentence.
  let end = -1;
  for (const match of cut.matchAll(/[.!?…](?=\s|$)/g)) end = match.index + 1;
  if (end >= max * 0.5) return cut.slice(0, end).trim();
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:–—-]+$/, '').trim();
}

/**
 * The choice took (career-ops: "verify each selection"): a native select
 * shows the label, a custom control shows the option's text near it.
 */
async function choiceRegistered(locator, kind, label) {
  if (typeof locator?.evaluate !== 'function') return false;
  const wanted = normalizedChoice(label);
  return locator.evaluate((element, { kind: fieldKind, wanted: text }) => {
    // Equal, never "contains" (review of #10715: "IT" is not "Italy").
    const same = (value) => String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase() === text;
    if (fieldKind === 'select') return same(element.options?.[element.selectedIndex]?.text);
    if (same(element.value) && element.getAttribute('aria-expanded') !== 'true') return true;
    // A text shown next to the control equal to the choice, never one inside a
    // list still open (NodeFilter.SHOW_TEXT = 4): an option is no proof of a choice.
    let node = element.parentElement;
    for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
      const walker = document.createTreeWalker(node, 4);
      for (let shown = walker.nextNode(); shown; shown = walker.nextNode()) {
        if (!shown.parentElement?.closest('[role="listbox"], [role="option"], option, script, style') && same(shown.textContent)) return true;
      }
    }
    return false;
  }, { kind, wanted }, { timeout: 2000 }).catch(() => false);
}

/**
 * A choice that redrew the form takes its control with it: Workday's «Country» draws the name and address
 * fields anew, the button that was pressed is another element, and choiceRegistered finds nothing to look
 * at (2026-10-07: the country was set and reported as not registered). The field of the same name, read
 * again, says whether the choice took.
 */
async function choiceShownAfterRedraw(page, field, label) {
  // The redraw follows the choice by a moment (a request on Workday): three seconds for it.
  for (let waited = 0; waited <= 3000; waited += 500) {
    const shown = await valueShownNow(page, field);
    const exact = normalizedChoice(shown) === normalizedChoice(label);
    const sameResidenceCountry = isResidenceCountryField(field)
      && residenceCountryCode(shown) && residenceCountryCode(shown) === residenceCountryCode(label);
    if (exact || sameResidenceCountry) return true;
    await page.waitForTimeout(500);
  }
  return false;
}

const tidy = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();

/** What the field of that name and kind shows in a fresh reading of the page ('' when it is not there). */
async function valueShownNow(page, field) {
  const fresh = await extractFields(page, { listboxOptions: false }).catch(() => null);
  const frame = Number.isInteger(field.frame) ? field.frame : 0;
  const inSameFrame = (candidate) => (Number.isInteger(candidate.frame) ? candidate.frame : 0) === frame;
  const current = fresh?.fields.find((candidate) => inSameFrame(candidate) && candidate.kind === field.kind && candidate.id === field.id)
    || fresh?.fields.find((candidate) => inSameFrame(candidate) && candidate.kind === field.kind && candidate.label === field.label);
  return String(current?.value || '');
}

/** A search answer is committed only after the chosen value replaces the raw query. */
async function searchValueCommitted(page, field, locator, value) {
  const shown = await valueShownNow(page, field);
  if (!searchHolds(shown, value)) return false;
  const raw = tidy(await locator.inputValue().catch(() => ''));
  if (raw !== tidy(value)) return true;
  // A few ATSes keep the query in the input after selecting its sole match;
  // a closed owned popup is the remaining native proof that it was committed.
  const expanded = typeof locator.getAttribute === 'function'
    ? await locator.getAttribute('aria-expanded').catch(() => null)
    : null;
  return expanded === 'false';
}

/** A search box (fields.mjs `search`) already holds the answer: its chosen value names what would be typed. */
export function searchHolds(shown, value) {
  const needle = tidy(value);
  const haystack = tidy(shown);
  if (!needle) return false;
  if (/^\+\d+$/.test(needle)) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^\\d])${escaped}(?=$|[^\\d])`).test(haystack);
  }
  return haystack.includes(needle);
}

/** Extract bare numeric figure for HTML `type="number"` / `inputmode="numeric"|"decimal"` inputs (ported from freehire/extension/lib/form.ts, MIT). */
export function numericInputValue(value) {
  const raw = String(value ?? '').trim();
  const match = /(\d[\d.,'\u2019\s]*\d|\d)\s*(k\b)?/i.exec(raw);
  if (!match?.[1]) return '';
  const cleaned = match[1]
    .replace(/[.,'\u2019\s](?=\d{3}(?!\d))/g, '')
    .replace(/['\u2019]/g, '')
    .replace(',', '.')
    .replace(/\s+/g, '');
  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric)) return '';
  return String(match[2] ? Math.round(numeric * 1000) : numeric);
}

const normalizedChoice = (value) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

const SECURITY_QUESTION_PLACEHOLDER_RE = /^(?:--+|(?:please\s+)?(?:select|choose|pick)(?:\s+(?:a|an|your))?(?:\s+(?:question|option|answer))?(?:\s*\.{2,})?|(?:bitte\s+)?(?:auswahlen|wahlen(?:\s+sie)?)|(?:seleziona(?:re)?|scegli(?:ere)?)|(?:choisir|choisissez|selectionnez)(?:\s+(?:une\s+)?(?:question|option))?(?:\s*\.{2,})?)$/i;
const isSecurityQuestionPlaceholder = (value) => {
  const label = normalizedChoice(value);
  return !label || SECURITY_QUESTION_PLACEHOLDER_RE.test(label);
};

const quoteAttributeSelectorValue = (value) => String(value || '').replace(/["\\]/g, '\\$&');

/**
 * The options belonging to the list that the just-clicked control opened.
 *
 * Workday/BrassRing can leave a prior popup mounted while opening the next
 * one. A frame-wide option locator then mixes the two catalogues and can
 * click a stale answer (or fail to register the current one). Prefer the
 * explicit aria-owned list captured by fields.mjs; for older controls without
 * ownership, use the last visible listbox, matching readListboxOptions(). The
 * frame-wide locator is retained only for legacy markup with no listbox
 * container at all.
 */
async function openedListbox(frame, field) {
  if (field?.ownedListAmbiguous) return { list: null, options: frame.locator('[role="option"]:visible'), blocked: true };
  const ownedList = field?.ownedList
    ? frame.locator(`[id="${quoteAttributeSelectorValue(field.ownedList)}"]`)
    : null;
  const usable = async (list) => {
    if (!list || typeof list.locator !== 'function') return null;
    const visible = typeof list.waitFor === 'function'
      ? await list.waitFor({ state: 'visible', timeout: 2500 }).then(() => true, () => false)
      : true;
    if (!visible) return null;
    const options = list.locator('[role="option"]:visible');
    const hasOptions = typeof options.first === 'function' && typeof options.first().waitFor === 'function'
      ? await options.first().waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false)
      : true;
    return hasOptions ? { list, options } : null;
  }
  if (ownedList) return (await usable(ownedList)) || { list: null, options: frame.locator('[role="option"]:visible'), blocked: true };
  const visibleLists = frame.locator('[role="listbox"]:visible');
  const list = typeof visibleLists.last === 'function' ? visibleLists.last() : null;
  const active = await usable(list);
  if (active) return active;
  const allLists = frame.locator('[role="listbox"]');
  const listCount = typeof allLists.count === 'function' ? await allLists.count() : 0;
  if (listCount > 0) {
    return {
      list: null,
      options: frame.locator('[role="option"]:visible'),
      blocked: true,
    };
  }
  return { list: frame, options: frame.locator('[role="option"]:visible') };
}

export function uniqueNormalizedOptionIndex(labels, selectedLabel) {
  const wanted = normalizedChoice(selectedLabel);
  const matches = labels.reduce((indices, label, index) => {
    if (normalizedChoice(label) === wanted) indices.push(index);
    return indices;
  }, []);
  return matches.length === 1 ? matches[0] : -1;
}

/**
 * A SuccessFactors combobox can paint the selected label before writing the
 * value that its form actually submits. If an associated hidden control exists,
 * require that control to carry the same label before the action is complete;
 * controls without such a companion use the visible choice as their commit.
 */
async function choiceCommitted(locator, field, label) {
  if (!await choiceRegistered(locator, field.kind, label)) return false;
  const wanted = normalizedChoice(label);
  return locator.evaluate((element, { field: snapshot, wanted: expected }) => {
    const same = (value) => String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase() === expected;
    const visibleId = String(element.id || snapshot.id || '').trim();
    const visibleName = String(element.getAttribute('name') || snapshot.name || '').trim();
    const baseId = visibleId.replace(/(?:[-_:](?:in|input|select))$/i, '');
    const roots = [
      element.closest('[role="group"], .field, .form-group, .application-question, li'),
      element.form,
    ].filter(Boolean);
    const hidden = [...new Set(roots.flatMap((root) => [...root.querySelectorAll('input[type="hidden"], select')]))];
    const related = hidden.filter((candidate) => {
      const candidateId = String(candidate.id || '').trim();
      const candidateName = String(candidate.getAttribute('name') || '').trim();
      if (visibleName && candidateName === visibleName) return true;
      if (visibleId && (candidateId === visibleId || candidate.getAttribute('data-aa-for') === visibleId)) return true;
      return Boolean(baseId && candidateId.startsWith(baseId));
    });
    return !related.length || related.some((candidate) => same(candidate.value || candidate.getAttribute('data-value')));
  }, { field, wanted }, { timeout: 2000 }).catch(() => false);
}

/**
 * SuccessFactors sometimes gives a nationality picklist a country name in
 * the form language while the planner used the candidate's wording (for
 * example «italiana» vs «italienne»). This is safe only for nationality
 * fields: the shared catalogue maps both labels to the same country code.
 */
export function nationalityOptionLabel(value, options, language = '') {
  const wanted = nationalityOf(value)?.code;
  if (!wanted) return '';
  const matches = [...new Set((options || []).map((option) => String(option || '').replace(/\s+/g, ' ').trim()))]
    .filter((option) => nationalityOf(option)?.code === wanted);
  if (matches.length === 1) return matches[0];
  const preferred = nationalityLabelOf(wanted, language);
  const preferredKey = normalizedChoice(preferred).replace(/\s*\((?:eu|ue|efta|aele|aels)\)\s*$/i, '');
  if (preferredKey) {
    const canonical = matches.find((option) => normalizedChoice(option).replace(/\s*\((?:eu|ue|efta|aele|aels)\)\s*$/i, '') === preferredKey);
    if (canonical) return canonical;
  }
  return language ? matches[0] || '' : '';
}

export const nationalityFieldLanguage = (label) => {
  const text = String(label || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (/\bnationalite\b|citoyennete/.test(text)) return 'fr';
  if (/staatsangeh|staatsburg/.test(text)) return 'de';
  if (/nazionalit|cittadinanz/.test(text)) return 'it';
  return 'en';
};

const nationalitySearchQuery = (value, label) => {
  const code = nationalityOf(value)?.code;
  const canonical = nationalityLabelOf(code, nationalityFieldLanguage(label)) || value;
  return String(canonical || '').normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z]{4,}/i)?.[0]?.slice(0, 4) || '';
};

const readOwnedListEntries = async (options) => (await options.allInnerTexts().catch(() => []))
  .map((label, index) => ({ label: String(label).replace(/\s+/g, ' ').trim(), index }))
  .filter(({ label }) => Boolean(label));

async function waitForNationalityOption(page, options, value, language) {
  const deadline = Date.now() + 5000;
  let entries = [];
  for (;;) {
    entries = await readOwnedListEntries(options);
    const selectedLabel = nationalityOptionLabel(value, entries.map(({ label }) => label), language);
    if (selectedLabel) return { entries, selectedLabel };
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { entries, selectedLabel: '' };
    await page.waitForTimeout(Math.min(200, remaining));
  }
}

/** The option's own element, or (after a re-render dropped our id) the radio with that label. */
async function radioLocator(page, field, option) {
  const byId = locatorFor(page, field, option.aaId);
  if (await byId.count()) return byId;
  const frame = page.frames()[field.frame || 0] || page.mainFrame();
  return frame.getByRole('radio', { name: option.label, exact: true }).first();
}

export function locatorFor(page, field, aaId = field.id) {
  const frame = page.frames()[field.frame || 0] || page.mainFrame();
  return frame.locator(`[data-aa-id="${aaId}"]`).first();
}

async function fillText(locator, value) {
  await locator.fill(value, { timeout: ACTION_TIMEOUT_MS });
  const current = await locator.inputValue().catch(() => '');
  if (current === value) return;
  // force: Workday draws the chosen value's pill over its search box.
  await locator.click({ force: true, timeout: ACTION_TIMEOUT_MS });
  await locator.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await locator.press('Backspace');
  await locator.pressSequentially(value, { delay: TYPE_DELAY_MS });
  // The locator is resolved in the field's own frame. A same-id control in
  // the parent frame must not make a failed fill look successful.
  const typed = await locator.inputValue().catch(() => '');
  if (typed !== value) throw new Error('choice_not_registered');
}

/**
 * A text input that opens suggestions (Workday's "Ländervorwahl" is a search:
 * "+41" must become the option "Schweiz (+41)"): the option containing the
 * typed value is picked; with no such option the focus moves on (Tab, not
 * Escape, which would close a surrounding dialog).
 */
const PROMPT_VISIBLE_SELECTORS = [
  '[role="option"]:visible',
  '[data-automation-id="promptOption"]:visible, [data-automation-id="selectOption"]:visible',
];

const isSearchableReferralField = (field) => Boolean(field?.search && isReferralSourceTopic(field));

async function readVisiblePromptOptions(frame) {
  for (const selector of PROMPT_VISIBLE_SELECTORS) {
    const promptLocator = frame.locator(selector);
    const raw = typeof promptLocator.allInnerTexts === 'function'
      ? await promptLocator.allInnerTexts().catch(() => [])
      : [];
    const labels = raw.map((label) => String(label || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (labels.length) return { locator: promptLocator, labels };
  }
  return { locator: frame.locator(PROMPT_VISIBLE_SELECTORS[0]), labels: [] };
}

async function waitForPromptOptions(page, frame, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const current = await readVisiblePromptOptions(frame);
    if (current.labels.length || Date.now() >= deadline) return current;
    await page.waitForTimeout(200);
  }
}

async function resetSearchInput(locator) {
  await Promise.resolve(locator.click({ force: true, timeout: ACTION_TIMEOUT_MS })).catch(() => {});
  const current = await Promise.resolve(locator.inputValue?.()).catch(() => '');
  if (current) {
    await Promise.resolve(locator.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A')).catch(() => {});
    await Promise.resolve(locator.press('Backspace')).catch(() => {});
    const afterBackspace = await Promise.resolve(locator.inputValue?.()).catch(() => '');
    if (afterBackspace) await Promise.resolve(locator.fill('', { timeout: ACTION_TIMEOUT_MS })).catch(() => {});
  }
}

/**
 * Workday referral-source prompts (`Come ci hai conosciuto?*`, `How did you hear about us?`) use
 * `<input data-uxi-widget-type="selectinput">` with category/sub-category menus that reject free-text URLs.
 * Browse empty categories first, then probe localized generic job-board/website/internet keywords, drilling
 * down up to 3 levels while never selecting a named third-party competitor.
 */
async function fillSearchableReferral(page, field, locator, fallbackValue) {
  if (await searchValueCommitted(page, field, locator, fallbackValue)) return;
  if (field.value && pickReferralSourceOption([field.value])) return;
  const frame = page.frames()[field.frame || 0] || page.mainFrame();
  const seen = [];
  const remember = (labels) => {
    for (const label of labels) {
      if (!seen.includes(label) && seen.length < 40) seen.push(label);
    }
  };

  const tryPickFromOpenPrompt = async (initial) => {
    let current = initial;
    for (let depth = 0; depth < 3; depth += 1) {
      if (!current.labels.length) current = await waitForPromptOptions(page, frame, 1800);
      remember(current.labels);
      const matched = pickReferralSourceOption(current.labels, fallbackValue);
      if (!matched) return false;
      await current.locator.nth(matched.index).click({ timeout: 4000 }).catch(() => {});
      const priorKey = current.labels.join('\n');
      let advanced = false;
      for (const deadline = Date.now() + 1800; Date.now() < deadline;) {
        await page.waitForTimeout(250);
        if (await searchValueCommitted(page, field, locator, matched.label)) return true;
        const next = await readVisiblePromptOptions(frame);
        remember(next.labels);
        if (next.labels.length && next.labels.join('\n') !== priorKey) {
          current = next;
          advanced = true;
          break;
        }
      }
      if (await searchValueCommitted(page, field, locator, matched.label)) return true;
      if (!advanced) return false;
    }
    return false;
  };

  // Phase 1: open top-level categories with an empty query (Workday prompt browse).
  await resetSearchInput(locator);
  await Promise.resolve(locator.press('Enter')).catch(() => {});
  let open = await waitForPromptOptions(page, frame, 2400);
  if (!open.labels.length) {
    await Promise.resolve(locator.press('ArrowDown')).catch(() => {});
    open = await waitForPromptOptions(page, frame, 1200);
  }
  if (open.labels.length && await tryPickFromOpenPrompt(open)) return;

  // Phase 2: filter with generic job-board/website/internet/other keywords (or the fallback URL on hybrid inputs).
  const probes = ['job board', 'portale', 'lavoro', 'sito web', 'internet', 'website', 'altro', 'other', fallbackValue]
    .map((item) => String(item || '').trim())
    .filter((item, index, list) => item && list.indexOf(item) === index);
  for (const query of probes) {
    await resetSearchInput(locator);
    await fillText(locator, query);
    await Promise.resolve(locator.press('Enter')).catch(() => {});
    const deadline = Date.now() + 1600;
    for (;;) {
      await page.waitForTimeout(250);
      if (await searchValueCommitted(page, field, locator, query)) return;
      const probeOptions = await readVisiblePromptOptions(frame);
      if (probeOptions.labels.length) {
        if (await tryPickFromOpenPrompt(probeOptions)) return;
        break;
      }
      if (Date.now() >= deadline) break;
    }
    if (await searchValueCommitted(page, field, locator, query)) return;
  }

  await Promise.resolve(locator.press('Tab')).catch(() => {});
  const failure = new Error(seen.length ? 'option_not_found' : 'suggestion_not_chosen');
  if (seen.length) failure.suggestions = seen;
  throw failure;
}

async function pickSuggestion(page, field, locator, value) {
  const frame = page.frames()[field.frame || 0] || page.mainFrame();
  const options = frame.locator('[role="option"]:visible');
  const needle = value.toLowerCase().trim();
  if (field.search) {
    // A search box answers after Enter and a request. Workday's takes the only match by itself («+41»
    // becomes the chosen «Switzerland (+41)» 0.3 s after Enter, measured 2026-10-07): the box is answered
    // when it SHOWS the value. A match is clicked only while it does not, never the chosen one again
    // (read 1.2 s after Enter, the first «option» with «+41» was the value just chosen). Five seconds
    // for it; then what is typed is no answer, and the field says so instead of leaving «+41» next to
    // the code the form had picked by itself.
    await locator.press('Enter').catch(() => {});
    for (const deadline = Date.now() + SUGGESTIONS_TIMEOUT_MS; Date.now() < deadline;) {
      await page.waitForTimeout(300);
      if (await searchValueCommitted(page, field, locator, value)) return;
      const texts = await options.allInnerTexts().catch(() => []);
      const phoneMatch = isPhoneCountryField(field) ? phoneCountryOptionLabel(value, texts) : '';
      const index = phoneMatch
        ? texts.findIndex((text) => normalizedChoice(text) === normalizedChoice(phoneMatch))
        : texts.findIndex((text) => text.toLowerCase().includes(needle));
      if (index >= 0) await options.nth(index).click({ timeout: 4000 }).catch(() => {});
    }
    if (await searchValueCommitted(page, field, locator, value)) return;
    await locator.press('Tab').catch(() => {});
    throw new Error('suggestion_not_chosen');
  }
  // A plain input shows its suggestions at once or has none.
  await page.waitForTimeout(500);
  const texts = await options.allInnerTexts().catch(() => []);
  if (!texts.length) return;
  const index = texts.findIndex((text) => text.toLowerCase().includes(needle));
  if (index >= 0) await options.nth(index).click({ timeout: 4000 });
  else await locator.press('Tab').catch(() => {});
}

/**
 * Types to filter, then clicks the option that carries the value. No option,
 * no choice: Enter would take whichever option is highlighted (career-ops,
 * Workday: never pick by position), so the field fails and is planned again.
 */
/**
 * An autocomplete that accepts only a listed option (SuccessFactors «Major», Damiani 2026-11-28: the agent typed the
 * diploma's text for 24 rounds and no suggestion was ever chosen). The literal answer has been typed and found no
 * option of that exact label; the remaining search keys (a field of study's portal-style names) are typed one by one,
 * the suggestions read, and one real option chosen: the label equal to the key, else the only suggestion that holds
 * the key as whole words. Never a positional pick. Every label seen is kept for the question to the candidate.
 */
export function pickSuggestionLabel(labels, key, { literal = false } = {}) {
  void literal;
  const wanted = suggestionForm(key);
  if (!wanted) return -1;
  // Only the exact label, as the portal writes it up to case, accents, spaces, punctuation and «&»/«and»: a key
  // held inside a longer name («Software Engineering» for «Engineering») is another field of study.
  const exact = labels.map((label, index) => ({ index, same: suggestionForm(label) === wanted })).filter((item) => item.same);
  return exact.length === 1 ? exact[0].index : -1;
}

const suggestionForm = (value) => normalizedChoice(value).replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

async function visibleSuggestionLabels(frame) {
  const visible = frame.locator('[role="option"]:visible');
  return (typeof visible.allInnerTexts === 'function' ? await visible.allInnerTexts().catch(() => []) : [])
    .map((label) => String(label).replace(/\s+/g, ' ').trim()).filter(Boolean);
}

async function chooseBySearchKeys(page, field, locator, frame, value, seen) {
  const keys = studyFieldSearchKeys(value).filter((key) => normalizedChoice(key) !== normalizedChoice(value));
  for (const key of keys) {
    await Promise.resolve(locator.press('ControlOrMeta+A')).catch(() => {});
    await Promise.resolve(locator.press('Backspace')).catch(() => {});
    await Promise.resolve(locator.pressSequentially(key.slice(0, 40), { delay: TYPE_DELAY_MS * 2, timeout: ACTION_TIMEOUT_MS })).catch(() => {});
    await frame.locator('[role="option"]:visible').first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    const labels = await visibleSuggestionLabels(frame);
    for (const label of labels) if (!seen.includes(label) && seen.length < 40) seen.push(label);
    const index = pickSuggestionLabel(labels, key, { literal: false });
    if (index >= 0) {
      await frame.locator('[role="option"]:visible').nth(index).click({ timeout: ACTION_TIMEOUT_MS });
      return labels[index];
    }
  }
  return '';
}

async function fillCombobox(page, field, locator, value) {
  await locator.click({ timeout: ACTION_TIMEOUT_MS });
  await locator.pressSequentially(value.slice(0, 40), { delay: TYPE_DELAY_MS * 2 });
  const frame = page.frames()[field.frame || 0] || page.mainFrame();
  // The exact label only (review of #10715): "IT" never picks "Italy".
  let selectedLabel = value;
  let option = frame.getByRole('option', { name: value, exact: true }).first();
  try {
    await option.waitFor({ state: 'visible', timeout: 4000 });
  } catch {
    // ATS picklists vary capitalization, whitespace and accents between the
    // displayed option and the planner's answer. Match one normalized exact
    // label before applying country-specific catalogue rules; never use a
    // substring or a positional fallback.
    const visibleOptions = frame.locator('[role="option"]:visible');
    const visibleLabels = (typeof visibleOptions.allInnerTexts === 'function'
      ? await visibleOptions.allInnerTexts().catch(() => [])
      : [])
      .map((label) => String(label).replace(/\s+/g, ' ').trim());
    const normalizedMatches = visibleLabels
      .map((label, index) => ({ label, index }))
      .filter(({ label }) => normalizedChoice(label) === normalizedChoice(value));
    if (normalizedMatches.length === 1) {
      selectedLabel = normalizedMatches[0].label;
      option = visibleOptions.nth(normalizedMatches[0].index);
      await option.waitFor({ state: 'visible', timeout: 4000 });
      await option.click({ timeout: ACTION_TIMEOUT_MS });
      return selectedLabel;
    }
    const nationality = isNationalityField(field.label);
    const residenceCountry = isResidenceCountryField(field);
    const phoneCountry = isPhoneCountryField(field);
    if (!nationality && !residenceCountry && !phoneCountry) {
      const seen = visibleLabels.filter((label) => label).slice(0, 40);
      if (isStudyFieldQuestion({ label: field.label, kind: 'combobox', selectLike: false })) {
        const chosen = await chooseBySearchKeys(page, field, locator, frame, value, seen);
        if (chosen) return chosen;
        // Nothing matched any key: always read what the emptied box lists too, so the candidate can choose among the
        // portal's own options (the filtered lists seen so far may hold only part of them).
        await Promise.resolve(locator.press('ControlOrMeta+A')).catch(() => {});
        await Promise.resolve(locator.press('Backspace')).catch(() => {});
        await Promise.resolve(locator.press('ArrowDown')).catch(() => {});
        await frame.locator('[role="option"]:visible').first().waitFor({ state: 'visible', timeout: 2500 }).catch(() => {});
        for (const label of await visibleSuggestionLabels(frame)) if (!seen.includes(label) && seen.length < 40) seen.push(label);
      }
      await locator.press('Escape').catch(() => {});
      const failure = new Error('option_not_found');
      failure.suggestions = seen;
      throw failure;
    }
    const options = frame.getByRole('option');
    const labels = (await options.allInnerTexts()).map((label) => String(label).replace(/\s+/g, ' ').trim()).filter(Boolean);
    selectedLabel = nationality
      ? nationalityOptionLabel(value, labels, nationalityFieldLanguage(field.label))
      : phoneCountry
        ? phoneCountryOptionLabel(value, labels)
        : residenceCountryOptionLabel(value, labels);
    // A generic combobox filters in the form language. The candidate answer
    // may be Italian ("italiana") while the French SuccessFactors list only
    // returns a result after the French prefix ("ital"). Retry with that
    // canonical query before declaring the nationality unavailable.
    if (!selectedLabel && (nationality || residenceCountry || phoneCountry)) {
      const query = nationalitySearchQuery(value, field.label);
      if (query) {
        await Promise.resolve(locator.press('ControlOrMeta+A')).catch(() => {});
        await Promise.resolve(locator.press('Backspace')).catch(() => {});
        await Promise.resolve(locator.pressSequentially(query, { delay: TYPE_DELAY_MS * 2, timeout: ACTION_TIMEOUT_MS })).catch(() => {});
        selectedLabel = (await waitForNationalityOption(page, options, value, nationalityFieldLanguage(field.label))).selectedLabel;
      }
    }
    if (!selectedLabel) {
      await locator.press('Escape').catch(() => {});
      throw new Error('option_not_found');
    }
    option = frame.getByRole('option', { name: selectedLabel, exact: true }).first();
    try {
      await option.waitFor({ state: 'visible', timeout: 4000 });
    } catch {
      const fallbackOptions = frame.locator('[role="option"]:visible');
      const fallbackLabels = (typeof fallbackOptions.allInnerTexts === 'function'
        ? await fallbackOptions.allInnerTexts().catch(() => [])
        : [])
        .map((label) => String(label).replace(/\s+/g, ' ').trim());
      const fallbackIndex = uniqueNormalizedOptionIndex(fallbackLabels, selectedLabel);
      if (!Number.isInteger(fallbackIndex) || fallbackIndex < 0) {
        await locator.press('Escape').catch(() => {});
        throw new Error('option_not_found');
      }
      option = fallbackOptions.nth(fallbackIndex);
      await option.waitFor({ state: 'visible', timeout: 4000 });
    }
  }
  await option.click({ timeout: ACTION_TIMEOUT_MS });
  return selectedLabel;
}

/** SuccessFactors' picklist: open it, wait for its options to load, click the one named. */
async function chooseInOwnedList(page, field, locator, value) {
  const frame = page.frames()[field.frame || 0] || page.mainFrame();
  const list = frame.locator(`[id="${String(field.ownedList).replace(/["\\]/g, '\\$&')}"]`);
  const nationality = isNationalityField(field.label);
  const residenceCountry = isResidenceCountryField(field);
  const phoneCountry = isPhoneCountryField(field);
  const countryLike = nationality || residenceCountry || phoneCountry;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt) {
      await locator.press('Escape').catch(() => {});
      await page.waitForTimeout(250);
    }
    await locator.click({ timeout: ACTION_TIMEOUT_MS });
    const options = list.getByRole('option');
    try {
      // Rolex's French nationality list is lazy: after the picklist opens it
      // has no option yet and only requests the page after a search prefix.
      // Keep the old long wait for ordinary picklists, but let nationality
      // continue to that safe, language-aware query when its list is empty.
      await options.first().waitFor({ state: 'visible', timeout: countryLike ? 2_000 : 10_000 });
    } catch {
      if (!countryLike) {
        await locator.press('Escape').catch(() => {});
        throw new Error('option_not_found');
      }
    }
    let entries = await readOwnedListEntries(options);
    const findSelectedLabel = () => {
      const labels = entries.map(({ label }) => label);
      const exact = entries.find(({ label }) => normalizedChoice(label) === normalizedChoice(value));
      const permit = isPermitField(field.label) && asksHeldStatus(field.label);
      const permitBoolean = permit ? permitBooleanOptionLabel(value, labels) : '';
      return exact?.label || permitBoolean || (nationality
        ? nationalityOptionLabel(value, labels, nationalityFieldLanguage(field.label))
        : phoneCountry
          ? phoneCountryOptionLabel(value, labels)
          : residenceCountryOptionLabel(value, labels));
    };
    let selectedLabel = findSelectedLabel();
    // Some SuccessFactors picklists do not expose the complete catalogue when
    // opened; they only fetch the matching page after keystrokes. Nationality
    // is safe to filter by a short country prefix, then resolve the localized
    // option («italiana» → «italienne»/«Italie») by the shared catalogue.
    if (!selectedLabel && countryLike) {
      const query = nationalitySearchQuery(value, field.label);
      if (query) {
        await Promise.resolve(locator.press('ControlOrMeta+A')).catch(() => {});
        await Promise.resolve(locator.press('Backspace')).catch(() => {});
        await Promise.resolve(locator.pressSequentially(query, { delay: TYPE_DELAY_MS * 2, timeout: ACTION_TIMEOUT_MS })).catch(() => {});
        const filtered = await waitForNationalityOption(page, options, value, nationalityFieldLanguage(field.label));
        entries = filtered.entries;
        selectedLabel = filtered.selectedLabel || findSelectedLabel();
      }
    }
    if (!selectedLabel) {
      await locator.press('Escape').catch(() => {});
      throw new Error('option_not_found');
    }
    const selected = entries.find(({ label }) => normalizedChoice(label) === normalizedChoice(selectedLabel));
    if (!selected) {
      await locator.press('Escape').catch(() => {});
      throw new Error('option_not_found');
    }
    await options.nth(selected.index).click({ timeout: ACTION_TIMEOUT_MS });
    // SuccessFactors writes the choice into the input a moment after the
    // click (Coop, 2026-10-03: «Nein» was there, the check had looked too
    // early). A Rolex picklist can also re-render once before committing the
    // choice, so give it one bounded retry instead of reporting a false
    // choice_not_registered and submitting a blank nationality.
    const deadline = Date.now() + 5000;
    for (;;) {
      if (await choiceRegistered(locator, field.kind, selectedLabel)) {
        // The visible text can be updated before SuccessFactors commits the
        // hidden form value. A real blur makes that delayed commit deterministic
        // without using Enter (which can submit the form on this ATS).
        await Promise.resolve(locator.press('Tab')).catch(() => {});
        const commitDeadline = Date.now() + 5000;
        for (;;) {
          if (await choiceCommitted(locator, field, selectedLabel)) return selectedLabel;
          const remaining = commitDeadline - Date.now();
          if (remaining <= 0) break;
          await page.waitForTimeout(Math.min(200, remaining));
        }
      }
      // SuccessFactors may replace the combobox after the choice is accepted.
      // The old locator then cannot observe the value even though the fresh
      // field already shows it; re-read that field before reporting a failure.
      if (await choiceShownAfterRedraw(page, field, selectedLabel)) return selectedLabel;
      if (Date.now() >= deadline) break;
      await page.waitForTimeout(Math.min(200, Math.max(0, deadline - Date.now())));
    }
  }
  throw new Error('choice_not_registered');
}

/** SAP UI5's date picker: its own input, in its shadow root, in the pattern it states. */
function parseMonthYear(value) {
  const text = String(value || '').trim();
  const iso = /^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/.exec(text);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]) };
  const my = /^(?:\d{1,2}[-/.])?(\d{1,2})[-/.](\d{4})$/.exec(text);
  if (my) return { year: Number(my[2]), month: Number(my[1]) };
  const yearOnly = /^(\d{4})$/.exec(text);
  if (yearOnly) return { year: Number(yearOnly[1]), month: 1 };
  const parsed = parsePortalDate(text);
  return parsed ? { year: parsed.year, month: parsed.month } : null;
}

const WORKDAY_DAY_SPIN_SELECTOR = '[role="spinbutton"][data-automation-id*="Day"], [role="spinbutton"][aria-label*="Day" i], [role="spinbutton"][aria-label*="Tag" i], [role="spinbutton"][aria-label*="Jour" i], [role="spinbutton"][aria-label*="Giorn" i], [role="spinbutton"][aria-label*="Día" i], [role="spinbutton"][aria-label*="Dia" i]';
const WORKDAY_MONTH_SPIN_SELECTOR = '[role="spinbutton"][data-automation-id*="Month"], [role="spinbutton"][aria-label*="Month" i], [role="spinbutton"][aria-label*="Monat" i], [role="spinbutton"][aria-label*="Mois" i], [role="spinbutton"][aria-label*="Mes" i]';
const WORKDAY_YEAR_SPIN_SELECTOR = '[role="spinbutton"][data-automation-id*="Year"], [role="spinbutton"][aria-label*="Year" i], [role="spinbutton"][aria-label*="Jahr" i], [role="spinbutton"][aria-label*="Ann" i], [role="spinbutton"][aria-label*="Año" i], [role="spinbutton"][aria-label*="Ano" i]';

async function writeWorkdaySpin(target, digits) {
  const isInput = await target.evaluate((el) => el.tagName === 'INPUT' || el.tagName === 'TEXTAREA').catch(() => false);
  if (isInput) {
    await target.fill(digits, { timeout: ACTION_TIMEOUT_MS });
    return;
  }
  await target.click({ timeout: ACTION_TIMEOUT_MS });
  await target.press('ControlOrMeta+a').catch(() => {});
  await target.press('Backspace').catch(() => {});
  await target.page().keyboard.type(digits, { delay: 20 });
}

export async function fillWorkdayDate(locator, value) {
  const my = parseMonthYear(value);
  if (!my || my.month < 1 || my.month > 12 || my.year < 1900 || my.year > 2100) throw new Error('date_unreadable');
  const spins = locator.locator('[role="spinbutton"]');
  const count = await spins.count();
  if (count < 2) throw new Error('workday_date_spinbuttons_missing');
  const monthSpin = locator.locator(WORKDAY_MONTH_SPIN_SELECTOR).first();
  const yearSpin = locator.locator(WORKDAY_YEAR_SPIN_SELECTOR).first();
  const mTarget = (await monthSpin.count()) ? monthSpin : spins.nth(0);
  const yTarget = (await yearSpin.count()) ? yearSpin : spins.nth(1);
  await writeWorkdaySpin(mTarget, String(my.month).padStart(2, '0'));
  await writeWorkdaySpin(yTarget, String(my.year));
  await yTarget.press('Tab').catch(() => {});
}

/** Fill a 3-spinbutton Workday full date wrapper (Day / Month / Year) from a full calendar date. */
export async function fillWorkdayFullDate(locator, value) {
  const date = parsePortalDate(value);
  if (!date || date.day < 1 || date.day > 31 || date.month < 1 || date.month > 12 || date.year < 1900 || date.year > 2100) {
    throw new Error('date_unreadable');
  }
  const spins = locator.locator('[role="spinbutton"]');
  const count = await spins.count();
  if (count < 3) throw new Error('workday_date_spinbuttons_missing');
  const daySpin = locator.locator(WORKDAY_DAY_SPIN_SELECTOR).first();
  const monthSpin = locator.locator(WORKDAY_MONTH_SPIN_SELECTOR).first();
  const yearSpin = locator.locator(WORKDAY_YEAR_SPIN_SELECTOR).first();
  const dTarget = (await daySpin.count()) ? daySpin : spins.nth(0);
  const mTarget = (await monthSpin.count()) ? monthSpin : spins.nth(1);
  const yTarget = (await yearSpin.count()) ? yearSpin : spins.nth(2);
  await writeWorkdaySpin(dTarget, String(date.day).padStart(2, '0'));
  await writeWorkdaySpin(mTarget, String(date.month).padStart(2, '0'));
  await writeWorkdaySpin(yTarget, String(date.year));
  await yTarget.press('Tab').catch(() => {});
}

async function fillUi5Date(locator, field, value) {
  const date = parsePortalDate(value);
  if (!date) throw new Error('date_unreadable');
  const pattern = /dd/.test(field.datePattern || '') && /MM/.test(field.datePattern) && /yyyy/.test(field.datePattern) ? field.datePattern : 'dd.MM.yyyy';
  const text = pattern.replace('yyyy', String(date.year)).replace('MM', String(date.month).padStart(2, '0')).replace('dd', String(date.day).padStart(2, '0'));
  const input = locator.locator('input').first();
  await input.fill(text, { timeout: ACTION_TIMEOUT_MS });
  // Committed by leaving the field (its change), never by Enter: on Coop's
  // SuccessFactors an Enter submitted the form (run 37118242131: the page came
  // back with its sections closed and nothing kept), outside the submission guard.
  await input.press('Tab').catch(() => {});
  for (let waited = 0; ; waited += 200) {
    if (await locator.evaluate((element) => String(element.value || ''), null, { timeout: 2000 }).catch(() => '') === text) return;
    if (waited >= 2000) throw new Error('date_not_registered');
    await locator.page().waitForTimeout(200);
  }
}

/** "YYYY-MM-DD", "DD.MM.YYYY" and "DD/MM/YYYY" → a date picker target. */
function parsePortalDate(value) {
  const text = String(value || '').trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (match) return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  match = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(text);
  return match ? { year: Number(match[3]), month: Number(match[2]), day: Number(match[1]) } : null;
}

const portalDateIso = ({ year, month, day }) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

async function comboContext(combo) {
  return combo.evaluate((element) => {
    const box = element.closest('[data-testid*="Select"], [data-testid="DatePickerInput"], [role="group"]')
      || element.parentElement?.parentElement || element.parentElement;
    return `${element.value || ''} ${box?.innerText || box?.textContent || ''}`.replace(/\s+/g, ' ').trim();
  }).catch(() => '');
}

/** The popup owned by a combobox, never an unrelated visible list in the frame. */
async function popupOwnedByCombo(frame, combo) {
  const relations = await Promise.all(['aria-controls', 'aria-owns'].map((attribute) => combo.getAttribute(attribute)));
  const ids = [...new Set(relations.flatMap((value) => String(value || '').split(/\s+/).filter(Boolean)))];
  let fallback = null;
  for (const id of ids) {
    const escapedId = id.replace(/["\\]/g, '\\$&');
    const popup = frame.locator(`[id="${escapedId}"]`).first();
    if (!await popup.count()) continue;
    if (!fallback) fallback = popup;
    const isListbox = await popup.evaluate((el) => el.getAttribute('role') === 'listbox' || Boolean(el.querySelector('[role="listbox"], [role="option"]'))).catch(() => false);
    if (isListbox) return popup;
  }
  return fallback;
}

async function chooseDatePickerYear(frame, combo, year) {
  try {
    await combo.click({ timeout: ACTION_TIMEOUT_MS });
    await combo.press('Control+A').catch(() => {});
    await combo.press('Backspace').catch(() => {});
    await combo.pressSequentially(String(year), { delay: TYPE_DELAY_MS * 2, timeout: ACTION_TIMEOUT_MS });
    const popup = await popupOwnedByCombo(frame, combo);
    if (!popup) throw new Error('date_picker_popup_unowned');
    const option = popup.getByRole('option', { name: String(year), exact: true }).first();
    await option.waitFor({ state: 'visible', timeout: 4000 });
    await option.click({ timeout: ACTION_TIMEOUT_MS });
    return true;
  } catch {
    await combo.press('Escape').catch(() => {});
    return false;
  }
}

async function chooseDatePickerMonth(frame, combo, month) {
  try {
    await combo.click({ timeout: ACTION_TIMEOUT_MS });
    await combo.press('ArrowDown').catch(() => {});
    // JOIN portals the month menu outside the date-picker root. Follow the
    // combobox's relation instead of indexing every visible option in the
    // frame, where another open list can shift the month index.
    const popup = await popupOwnedByCombo(frame, combo);
    if (!popup) throw new Error('date_picker_popup_unowned');
    const options = popup.locator('[role="option"]:visible');
    await options.nth(month - 1).waitFor({ state: 'visible', timeout: 4000 });
    await options.nth(month - 1).click({ timeout: ACTION_TIMEOUT_MS });
    return true;
  } catch {
    await combo.press('Escape').catch(() => {});
    return false;
  }
}

/** Commit an Umantis date through the same calendar that updates its hidden controls. */
async function fillUmantisDate(page, field, locator, value) {
  const date = parsePortalDate(value);
  if (!date) throw new Error('invalid_date');
  const frame = page.frames()[field.frame || 0] || page.mainFrame();
  await frame.locator(field.dateTrigger).click({ timeout: ACTION_TIMEOUT_MS });
  const picker = frame.locator('#ui-datepicker-div:visible');
  await picker.locator('select.ui-datepicker-year').selectOption(String(date.year), { timeout: ACTION_TIMEOUT_MS });
  await picker.locator('select.ui-datepicker-month').selectOption(String(date.month - 1), { timeout: ACTION_TIMEOUT_MS });
  await picker.locator(`td[data-month="${date.month - 1}"][data-year="${date.year}"] a`)
    .getByText(String(date.day), { exact: true }).click({ timeout: ACTION_TIMEOUT_MS });
  const committed = await locator.evaluate((element, expected) => {
    const group = element.getAttribute('data-group-id');
    const picker = element.closest('fieldset.date.singular-input');
    return Object.entries(expected).every(([part, value]) => {
      const input = picker?.querySelector(`input[type="hidden"][id="${group}_${part}"][name]`);
      return input?.form === element.form && Number(input.value) === value;
    });
  }, date);
  if (!committed) throw new Error('date_not_registered');
}

/** Fill the JOIN/Zag date picker without exposing its internal controls as answers. */
async function fillDatePicker(page, field, locator, value) {
  const date = parsePortalDate(value);
  if (!date || date.month < 1 || date.month > 12 || date.day < 1 || date.day > 31) throw new Error('invalid_date');
  const wanted = portalDateIso(date);
  const frame = page.frames()[field.frame || 0] || page.mainFrame();
  const target = () => locator.locator(`[data-value="${wanted}"]:not([data-disabled]):not([data-outside-range])`).first();
  const targetVisible = async () => await target().count() > 0 && await target().isVisible().catch(() => false);

  if (!await targetVisible()) {
    const combos = locator.locator('input[role="combobox"]');
    const comboCount = await combos.count();
    const values = await Promise.all(Array.from({ length: comboCount }, (_, index) => combos.nth(index).inputValue().catch(() => '')));
    const contexts = await Promise.all(Array.from({ length: comboCount }, (_, index) => comboContext(combos.nth(index))));
    const yearIndex = values.findIndex((value) => value.trim() === String(date.year)) >= 0
      ? values.findIndex((value) => value.trim() === String(date.year))
      : contexts.findIndex((context) => context.trim() === String(date.year));
    const year = yearIndex >= 0 ? combos.nth(yearIndex) : comboCount >= 2 ? combos.nth(0) : null;
    const month = comboCount >= 2 ? combos.nth(yearIndex >= 0 ? (yearIndex === 0 ? 1 : 0) : 1) : null;
    if (year) await chooseDatePickerYear(frame, year, date.year);
    if (month && !await targetVisible()) await chooseDatePickerMonth(frame, month, date.month);
  }

  // Comboboxes are the fast path; month arrows are a bounded fallback for
  // portals that expose the grid but not usable option menus.
  for (let attempt = 0; attempt < 600 && !await targetVisible(); attempt += 1) {
    const shown = await locator.locator('[data-part="table-cell-trigger"]:visible:not([data-outside-range])').first().getAttribute('data-value').catch(() => '');
    if (!shown) break;
    const [year, month] = shown.split('-').map(Number);
    const forward = year * 12 + month < date.year * 12 + date.month;
    const arrow = locator.locator(`[data-part="${forward ? 'next' : 'prev'}-trigger"]`).first();
    const namedArrow = locator.getByRole('button', { name: forward ? /next month/i : /previous month/i }).first();
    const control = (await arrow.count()) ? arrow : namedArrow;
    if (!await control.count()) break;
    await control.click({ timeout: ACTION_TIMEOUT_MS });
    await page.waitForTimeout(20);
  }
  if (!await targetVisible()) throw new Error('date_not_found');
  await target().click({ timeout: ACTION_TIMEOUT_MS });
}

async function dateRegistered(locator, value) {
  const date = parsePortalDate(value);
  if (!date) return false;
  const wanted = portalDateIso(date);
  return locator.evaluate((element, expected) => {
    const selected = element.querySelector('[data-part="table-cell-trigger"][data-selected], [data-part="table-cell-trigger"][aria-selected="true"]')?.getAttribute('data-value');
    const hidden = [...element.querySelectorAll('input')].some((input) => input.value === expected);
    return selected === expected || hidden;
  }, wanted, { timeout: 2000 }).catch(() => false);
}

/**
 * @param {import('playwright').Page} page
 * @param {Array<object>} fields snapshot fields
 * @param {Array<{fieldId:string, action:string, value:string, document:string}>} actions
 * @param {{cv:string, cover_letter:string}} files local paths (a requested document, extra_N: its paths)
 * @returns {Promise<Array<{fieldId:string, ok:boolean, error?:string, files?:number}>>} files: how many files an upload set
 */
/**
 * Chooses the files and waits for what that started. umantis (2026-10-03)
 * sends a file as soon as it is chosen, one at a time: the letter was still
 * at 15% when the CV went in and the send button was reached. The requests the
 * choice starts (never a plain GET: an image, a script) are followed until
 * none has been in flight for UPLOAD_QUIET_MS — bounded, and a short pause on
 * a form that sends its files with the submit.
 */
async function observeFileUpload(page, setFiles, {
  settleMs = UPLOAD_SETTLE_MS, quietMs = UPLOAD_QUIET_MS, now = Date.now,
  onSelection = () => {}, expectedNames = [], checkWidgetReceipt,
} = {}) {
  const inFlight = new Set();
  const uploads = new Set();
  const failed = new Set();
  const accepted = new Set();
  let widgetOutcome = 'pending';
  const workdayPage = (() => {
    try {
      const url = new URL(page.url());
      return /^[^.]+\.wd\d+\.myworkdayjobs\.com$/i.test(url.hostname) ? url : null;
    } catch {
      return null;
    }
  })();
  const requestHasExpectedFile = (request) => {
    if (!expectedNames.length || typeof request.postData !== 'function') return false;
    try {
      const body = String(request.postData() || '');
      return expectedNames.some((name) => body.includes(name));
    } catch {
      return false;
    }
  };
  const isWorkdayStructuredUpload = (request) => {
    if (!workdayPage || typeof request.url !== 'function') return false;
    let url;
    try {
      url = new URL(request.url(), workdayPage.href);
    } catch {
      return false;
    }
    if (url.origin !== workdayPage.origin) return false;
    const pathSegments = url.pathname.split('/').filter(Boolean);
    const uploadPath = pathSegments.some((segment) => /(?:upload|file|attachment|document|resume|cv)/i.test(segment));
    return uploadPath || (/\/wday\/cxs\//i.test(url.pathname) && requestHasExpectedFile(request));
  };
  const isUploadRequest = (request) => {
    const contentType = String(request.headers?.()['content-type'] || '');
    return /multipart\/form-data|application\/(?:octet-stream|pdf|msword|vnd\.openxmlformats-officedocument\.|vnd\.oasis\.opendocument\.)/i.test(contentType)
      || (/application\/json/i.test(contentType) && isWorkdayStructuredUpload(request));
  };
  const started = (request) => {
    if (request.method() === 'GET') return;
    inFlight.add(request);
    if (isUploadRequest(request)) uploads.add(request);
  };
  const ended = (request) => { inFlight.delete(request); };
  const failedRequest = (request) => {
    if (uploads.has(request) && !accepted.has(request)) failed.add(request);
    ended(request);
  };
  const received = (response) => {
    const request = response.request();
    if (!uploads.has(request)) return;
    if (response.status() >= 400) failed.add(request);
    else if (response.status() >= 200 && response.status() < 300) accepted.add(request);
  };
  page.on('request', started);
  page.on('requestfinished', ended);
  page.on('requestfailed', failedRequest);
  page.on('response', received);
  try {
    await setFiles();
    // Record the selected files before waiting for portal-side processing:
    // an upload can return an error after the browser has already selected it.
    onSelection();
    const deadline = now() + settleMs;
    let quietSince = now();
    while (now() < deadline) {
      await dismissOptionalAutofill(page);
      if (inFlight.size) quietSince = now();
      else if (now() - quietSince >= quietMs) {
        if (failed.size || !checkWidgetReceipt) break;
        widgetOutcome = await checkWidgetReceipt();
        if (widgetOutcome !== 'pending') break;
      }
      await page.waitForTimeout(150);
    }
  } finally {
    page.off('request', started);
    page.off('requestfinished', ended);
    page.off('requestfailed', failedRequest);
    page.off('response', received);
  }
  if (failed.size) throw new Error('upload_http_failed');
  if (checkWidgetReceipt) {
    const outcome = widgetOutcome === 'pending' ? await checkWidgetReceipt() : widgetOutcome;
    if (outcome === 'rejected') throw new Error('upload_widget_rejected');
    if (outcome === 'unreadable') throw new Error('upload_widget_unreadable');
    if (outcome !== 'accepted') throw new Error('upload_not_confirmed');
    return { accepted: true };
  }
  return { accepted: accepted.size > 0 };
}

/** Only a completed DOM read can identify a control as non-LBWP. */
async function readLbwpUpload(locator) {
  if (typeof locator?.evaluate !== 'function') return 'unreadable';
  const state = await locator.evaluate(function readLbwpState(element) {
    const widget = element.closest('.lbwp-form .upload-field');
    if (!widget || element.type !== 'file' || element.multiple) return null;
    const container = element.closest('.default-container');
    const fileInputs = widget.querySelectorAll('input[type="file"]');
    const references = container?.querySelectorAll('input[type="hidden"][data-cfg-key]');
    const states = container?.querySelectorAll('.upload-state-container');
    if (fileInputs.length !== 1 || references?.length !== 1 || states?.length !== 1) {
      return 'unreadable';
    }
    const finished = !states[0].classList.contains('in-progress');
    const uploaded = finished && widget.classList.contains('file-uploaded');
    // LBWP writes the reset link when its response handler finishes, even for
    // an application error. Only status=success adds .file-uploaded.
    return {
      slot: references[0].getAttribute('data-cfg-key') || '',
      reference: references[0].value.trim(),
      uploaded,
      rejected: finished && !uploaded && Boolean(states[0].querySelector('.resetUpload')),
    };
  }, undefined, { timeout: ACTION_TIMEOUT_MS }).catch(() => 'unreadable');
  if (state === null) return null;
  return state?.slot && typeof state.reference === 'string' && typeof state.uploaded === 'boolean' ? state : 'unreadable';
}

async function chooseUploadControl(page, locator, setFiles, paths, options) {
  const before = await readLbwpUpload(locator);
  if (before === 'unreadable') throw new Error('upload_widget_unreadable');
  let widgetReceipt;
  const receipt = await observeFileUpload(page, async () => {
    try {
      await setFiles();
    } catch (error) {
      if (before) throw new Error('upload_selection_failed');
      throw error;
    }
  }, {
    ...options,
    expectedNames: (Array.isArray(paths) ? paths : [paths]).map((file) => path.basename(file)),
    ...(before ? { checkWidgetReceipt: async () => {
      const current = await readLbwpUpload(locator);
      if (!current || current === 'unreadable' || !current.slot || current.slot !== before.slot) return 'unreadable';
      if (current.uploaded && current.reference && current.reference !== before.reference) {
        widgetReceipt = { slot: current.slot, reference: current.reference };
        return 'accepted';
      }
      if (current.rejected && (!before.rejected || current.reference !== before.reference)) return 'rejected';
      return 'pending';
    } } : {}),
  });
  if (widgetReceipt) lbwpSelectionReceipts.set(receipt, widgetReceipt);
  return receipt;
}

export function chooseFiles(page, locator, paths, options = {}) {
  return chooseUploadControl(page, locator, () => locator.setInputFiles(paths, { timeout: UPLOAD_INPUT_TIMEOUT_MS }), paths, options);
}

export async function chooseChooserFiles(page, chooser, paths, options = {}) {
  const input = await Promise.resolve().then(() => chooser.element()).catch(() => null);
  return chooseUploadControl(page, input, () => chooser.setFiles(paths), paths, options);
}

/**
 * The files to put into a file input: all of the document's, as one PDF when the input takes a single file
 * (upload-files.mjs). Throws `document_not_accepted` when that is impossible.
 * @param {string[]} paths
 * @param {import('playwright').Locator | import('playwright').ElementHandle} locator
 * @param {{multiple?: boolean}} [known] a file chooser says by itself whether it takes several
 */
export async function pathsForInput(paths, locator, { multiple = null } = {}) {
  if (!needsFieldLimits(paths)) return paths;
  const several = multiple ?? (paths.length > 1 && await locator.evaluate((element) => Boolean(element.multiple)).catch(() => false));
  const accept = await locator.evaluate((element) => String(element.getAttribute?.('accept') || '')).catch(() => '');
  return uploadPathsFor(paths, { multiple: several === true, accept });
}

/**
 * Check the receipt for the selected control before proceeding with the form.
 * @param {import('playwright').Page} page
 * @param {import('playwright').Locator | import('playwright').ElementHandle} locator
 * @param {string[]} paths
 * @param {{selection?: {accepted?: boolean, uploadAccepted?: boolean}, acceptedResponse?: boolean, timeoutMs?: number}} options
 */
export async function uploadReceipt(page, locator, paths, {
  selection, acceptedResponse = selection?.accepted === true || selection?.uploadAccepted === true, timeoutMs = 60_000,
} = {}) {
  const names = paths.map((file) => path.basename(file));
  if (!names.length) return false;
  const widget = await readLbwpUpload(locator);
  if (widget === 'unreadable') return false;
  const widgetReceipt = lbwpSelectionReceipts.get(selection);
  // An HTTP receipt is never an LBWP receipt. A confirmed LBWP upload also
  // has to retain the same slot and reference when the runner rechecks it.
  if (widget || widgetReceipt) {
    return names.length === 1 && widget?.uploaded === true
      && widget.slot === widgetReceipt?.slot && widget.reference === widgetReceipt?.reference;
  }
  const requiresPortalReceipt = /workday/i.test(page.url());
  const deadline = Date.now() + timeoutMs;
  do {
    const alerts = await page.locator('[role="alert"]:visible').allInnerTexts().catch(() => []);
    if (/(?:upload|file|document).{0,40}(?:fail|error|unable|could not|couldn['’]t)|(?:fail|error).{0,40}(?:upload|file|document)/i.test(alerts.join(' '))) return false;
    const inputRead = await locator.evaluate((element) => [...(element.files || [])].map((file) => file.name))
      .then((names) => ({ ok: true, names }))
      .catch(() => ({ ok: false, names: [] }));
    const inputNames = inputRead.names;
    const visibleNames = await Promise.all(names.map((name) => page.getByText(name, { exact: false }).first().isVisible().catch(() => false)));
    const inputHasFiles = names.every((name) => inputNames.includes(name));
    // observeFileUpload sets acceptedResponse only after a recognized upload request
    // receives a successful response. A boolean response cannot account for
    // every file in a multi-file selection, and a failed locator read is not
    // proof that a portal replaced the input with a valid receipt.
    const responseReceipt = acceptedResponse && names.length === 1 && inputRead.ok && inputNames.length === 0;
    const visibleReceipt = !requiresPortalReceipt && names.every((name, index) => visibleNames[index]);
    const inputReceipt = inputHasFiles && (!requiresPortalReceipt || acceptedResponse);
    if (responseReceipt || visibleReceipt || inputReceipt) {
      const latestAlertRead = await page.locator('[role="alert"]:visible').allInnerTexts()
        .then((alerts) => ({ ok: true, alerts }))
        .catch(() => ({ ok: false, alerts: [] }));
      if (!latestAlertRead.ok) return false;
      if (/(?:upload|file|document).{0,40}(?:fail|error|unable|could not|couldn['’]t)|(?:fail|error).{0,40}(?:upload|file|document)/i.test(latestAlertRead.alerts.join(' '))) return false;
      return true;
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(250);
  } while (true);
  return false;
}

/**
 * The local paths of one document: the CV, the letter, or the files of a requested document (extra_N), with
 * those of the documents that go into the same field (upload-files.mjs withCompanions).
 */
export function documentPaths(files, document, companions = []) {
  return [document, ...companions].flatMap((slot) => files?.[slot] || []).filter((path) => typeof path === 'string' && path);
}

/**
 * What a failed choice leaves for the owner to read: the control's own label and kind, and the options the page
 * offered when the value was looked for (the portal's labels, never the candidate's answer). An empty list says the
 * combobox's options were not read (closed listbox); a full one says the answer is not among them.
 */
export function optionFailureDiagnostics(field) {
  const options = Array.isArray(field?.options) ? field.options : [];
  return {
    label: String(field?.label || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    kind: String(field?.kind || field?.inputType || ''),
    ...(field?.widget ? { widget: String(field.widget).slice(0, 40) } : {}),
    optionCount: options.length,
    offered: options.slice(0, 12).map((option) => String(option?.label ?? option ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)),
  };
}

export async function applyActions(page, fields, actions, files, {
  pause = () => page.waitForTimeout(150 + Math.floor(Math.random() * 250)),
  onUploadSelection = () => {},
  errors = [],
  // Field memory (field-memory.mjs): the way of filling to use for a plain text box, native select or checkbox.
  // Absent = what has always been done, and no `method` in the results.
  methodFor = null,
} = {}) {
  const byId = new Map(fields.map((field) => [field.id, field]));
  const results = [];
  for (const action of actions) {
    const field = byId.get(action.fieldId);
    if (!field || action.action === 'skip') continue;
    // How many files an upload set, for the record of what left (submit.mjs).
    let uploaded = 0;
    let choiceObservation;
    let choiceLocator;
    const method = methodFor ? methodFor(field) : null;
    const usual = (family) => !method || method === DEFAULT_METHOD[family];
    try {
      await dismissOptionalAutofill(page);
      const locator = locatorFor(page, field);
      if (action.action === 'upload') {
        const paths = documentPaths(files, action.document, action.companions);
        if (!paths.length) throw new Error('document_unavailable');
        const selectedPaths = await pathsForInput(paths, locator);
        const receipt = await chooseFiles(page, locator, selectedPaths.length > 1 ? selectedPaths : selectedPaths[0], {
          onSelection: () => onUploadSelection(field.id, selectedPaths),
        });
        // The candidate's files that went in, be it as one PDF.
        uploaded = paths.length;
        const result = rememberUploadedPaths({ fieldId: field.id, ok: true, files: uploaded, ...(receipt.accepted ? { uploadAccepted: true } : {}) }, selectedPaths);
        const widgetReceipt = lbwpSelectionReceipts.get(receipt);
        if (widgetReceipt) lbwpSelectionReceipts.set(result, widgetReceipt);
        results.push(result);
        await pause();
        continue;
      } else if (action.action === 'check' || action.action === 'uncheck') {
        const wanted = action.action === 'check';
        choiceLocator = locator;
        const frames = page.frames();
        const frame = frames[field.frame || 0] || page.mainFrame();
        choiceObservation = await beginChoiceObservation(locator, wanted, frame, frames.indexOf(frame));
        if (usual('choice')) await setChoice(locator, wanted, { observation: choiceObservation });
        else await setChoiceByMethod(locator, wanted, method, { timeout: ACTION_TIMEOUT_MS });
        const registered = await locator.isChecked({ timeout: 2000 }).catch(() => null);
        choiceObservation.registeredChecked = registered;
        if (registered !== wanted) throw new Error('choice_not_registered');
      } else if (field.kind === 'radio') {
        const option = field.options.find((item) => item.label === action.value || item.value === action.value);
        if (!option) throw new Error('radio_option_missing');
        await setChoice(await radioLocator(page, field, option), true, { kind: 'radio' });
      } else if (['select', 'listbox', 'combobox'].includes(field.kind || field.inputType)) {
        const effectiveKind = field.kind || field.inputType;
        if (field.ownedListAmbiguous) throw new Error('option_owner_ambiguous');
        let selectedLabel = action.value;
        if (effectiveKind === 'select') {
          const exact = (field.options || []).find((option) => normalizedChoice(option.label) === normalizedChoice(action.value));
          const nationality = isNationalityField(field.label);
          const phoneCountry = isPhoneCountryField(field);
          selectedLabel = exact?.label || (nationality
            ? nationalityOptionLabel(action.value, (field.options || []).map((option) => option.label), nationalityFieldLanguage(field.label))
            : phoneCountry
              ? phoneCountryOptionLabel(action.value, field.options || [])
              : residenceCountryOptionLabel(action.value, field.options || []));
          if (!selectedLabel) throw new Error('option_not_found');
          if (usual('select')) await locator.selectOption({ label: selectedLabel }, { timeout: ACTION_TIMEOUT_MS });
          else await selectNativeByMethod(locator, field, selectedLabel, method, { timeout: ACTION_TIMEOUT_MS });
        } else if (field.widget === 'jquery-selectmenu') {
          const matches = (field.options || []).filter(option => normalizedChoice(option.label) === normalizedChoice(action.value));
          if (matches.length !== 1) throw new Error('option_owner_ambiguous');
          const option = matches[0];
          const frame = page.frames()[field.frame || 0] || page.mainFrame();
          const quote = value => String(value).replace(/["\\]/g, '\\$&');
          await locator.click({ timeout: ACTION_TIMEOUT_MS });
          const menu = frame.locator(`[id="${quote(field.ownedList)}"]`);
          const item = menu.getByText(option.label, { exact: true });
          if (await item.count() !== 1) throw new Error('option_owner_ambiguous');
          await item.click({ timeout: ACTION_TIMEOUT_MS });
          const selected = await frame.locator(`select[id="${quote(field.nativeSelectId)}"]`).evaluate((select, value) => select.value === value, option.value);
          if (!selected) throw new Error('choice_not_registered');
          results.push({ fieldId: field.id, ok: true });
          await pause();
          continue;
        } else if (field.widget === 'jquery-multiselect') {
          const option = (field.options || []).find(option => normalizedChoice(option.label) === normalizedChoice(action.value));
          if (!option) throw new Error('option_not_found');
          await locator.click({ timeout: ACTION_TIMEOUT_MS });
          const frame = page.frames()[field.frame || 0] || page.mainFrame();
          const quote = value => String(value).replace(/["\\]/g, '\\$&');
          const checkbox = frame.locator(`input[name="multiselect_${quote(field.nativeSelectId)}"][value="${quote(option.value)}"]`);
          if (await checkbox.count() !== 1) throw new Error('option_owner_ambiguous');
          await checkbox.setChecked(true, { timeout: ACTION_TIMEOUT_MS });
          await locator.press('Escape').catch(() => {});
          const selected = await frame.locator(`select[id="${quote(field.nativeSelectId)}"]`).evaluate((select, value) => [...select.selectedOptions].some(option => option.value === value), option.value);
          if (!selected) throw new Error('choice_not_registered');
          results.push({ fieldId: field.id, ok: true });
          await pause();
          continue;
        } else if (effectiveKind === 'listbox') {
          // Workday / BrassRing: open the listbox and click the option.
          await locator.click({ timeout: ACTION_TIMEOUT_MS });
          const frame = page.frames()[field.frame || 0] || page.mainFrame();
          const countryLike = isNationalityField(field.label) || isResidenceCountryField(field) || isPhoneCountryField(field);
          const securityChoice = action.evidence === 'account_security_question';
          const { list, options: visibleOptions, blocked } = await openedListbox(frame, field);
          if (blocked) throw new Error('listbox_not_open');
          if ((countryLike || securityChoice) && typeof visibleOptions.first === 'function') {
            await visibleOptions.first().waitFor?.({ state: 'visible', timeout: 2500 }).catch(() => {});
          }
          const labels = (countryLike || securityChoice)
            ? (await visibleOptions.allInnerTexts().catch(() => [])).map((label) => String(label).replace(/\s+/g, ' ').trim()).filter(Boolean)
            : [];
          const usableSecurity = securityChoice
            ? labels.filter((label) => !isSecurityQuestionPlaceholder(label))
            : [];
          const exact = (securityChoice ? usableSecurity : labels)
            .find((label) => normalizedChoice(label) === normalizedChoice(action.value));
          const ordinalFrom = (value) => Number(/(\d+)/.exec(String(value || ''))?.[1] || 0);
          const labelSecurityIndex = securityChoice ? ordinalFrom(field.label) : 0;
          const nameSecurityIndex = securityChoice ? ordinalFrom(field.name) : 0;
          const securityIndex = labelSecurityIndex || nameSecurityIndex || 1;
          const usableMatch = securityChoice && securityIndex >= 1 && securityIndex <= usableSecurity.length
            ? usableSecurity[securityIndex - 1]
            : '';
          const rawMatch = securityChoice && labelSecurityIndex >= 1 && labelSecurityIndex <= labels.length
            ? labels[labelSecurityIndex - 1]
            : '';
          const securityFallback = !securityChoice
            ? ''
            : usableMatch || (rawMatch && !isSecurityQuestionPlaceholder(rawMatch) ? rawMatch : '');
          selectedLabel = exact || (isNationalityField(field.label)
            ? nationalityOptionLabel(action.value, labels, nationalityFieldLanguage(field.label))
            : isPhoneCountryField(field)
              ? phoneCountryOptionLabel(action.value, labels)
              : isResidenceCountryField(field)
                ? residenceCountryOptionLabel(action.value, labels)
                : securityChoice
                  ? securityFallback
                  : action.value);
          if (!selectedLabel) throw new Error('option_not_found');
          const option = typeof list.getByRole === 'function'
            ? list.getByRole('option', { name: selectedLabel, exact: true }).first()
            : frame.getByRole('option', { name: selectedLabel, exact: true }).first();
          await option.click({ timeout: 6000 });
        } else if (field.widget === 'docuware-autocomplete') {
          const frame = page.frames()[field.frame || 0] || page.mainFrame();
          const trigger = locator.locator(
            'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " formControl ")][1]//button[contains(concat(" ", normalize-space(@class), " "), " ac-button ")]',
          ).first();
          await trigger.click({ timeout: ACTION_TIMEOUT_MS });
          const list = frame.locator('.dw-autocomplete ul.select-list:visible').last();
          await list.waitFor({ state: 'visible', timeout: 4000 });
          const items = list.locator('li:visible');
          await items.first().waitFor?.({ state: 'visible', timeout: 2500 }).catch(() => {});
          const entries = await readOwnedListEntries(items);
          const labels = entries.map(({ label }) => label);
          const exact = entries.find(({ label }) => normalizedChoice(label) === normalizedChoice(action.value));
          selectedLabel = exact?.label || (isNationalityField(field.label)
            ? nationalityOptionLabel(action.value, labels, nationalityFieldLanguage(field.label))
            : isResidenceCountryField(field)
              ? residenceCountryOptionLabel(action.value, labels)
              : '');
          const chosen = selectedLabel
            ? entries.find(({ label }) => normalizedChoice(label) === normalizedChoice(selectedLabel))
            : null;
          if (!chosen) {
            await trigger.press('Escape').catch(() => {});
            throw new Error('option_not_found');
          }
          await items.nth(chosen.index).click({ timeout: ACTION_TIMEOUT_MS });
          await locator.press('Tab').catch(() => {});
          const committed = await locator.inputValue().catch(() => '');
          if (normalizedChoice(committed) !== normalizedChoice(chosen.label)) throw new Error('choice_not_registered');
          results.push({ fieldId: field.id, ok: true });
          await pause();
          continue;
        } else if (field.selectLike) {
          selectedLabel = await chooseInOwnedList(page, field, locator, action.value);
        } else {
          selectedLabel = await fillCombobox(page, field, locator, action.value);
        }
        // A click that did not take leaves the field empty while the run goes on as if answered.
        // SuccessFactors commits a custom picklist on blur; do that without
        // Enter, which can submit the form on this ATS.
        if (field.selectLike && typeof locator.press === 'function') await locator.press('Tab');
        const registered = field.selectLike
          ? await choiceCommitted(locator, field, selectedLabel)
          : await choiceRegistered(locator, effectiveKind, selectedLabel);
        if (!registered && !await choiceShownAfterRedraw(page, field, selectedLabel)) throw new Error('choice_not_registered');
      } else if (field.kind === 'date') {
        await fillDatePicker(page, field, locator, action.value);
        if (!await dateRegistered(locator, action.value)) throw new Error('date_not_registered');
      } else if (field.widget === 'ui5-date') {
        await fillUi5Date(locator, field, action.value);
      } else if (field.widget === 'umantis-date') {
        await fillUmantisDate(page, field, locator, action.value);
      } else if (field.widget === 'workday-full-date') {
        await fillWorkdayFullDate(locator, action.value);
      } else if (field.widget === 'workday-date') {
        await fillWorkdayDate(locator, action.value);
      } else if (field.search && (searchHolds(field.value, action.value)
        || (isSearchableReferralField(field) && Boolean(pickReferralSourceOption([field.value]))))) {
        // The search box already holds this answer (Workday sets the phone code with the country): typed
        // and chosen again, it would be the chosen value that gets clicked.
      } else if (isSearchableReferralField(field)) {
        await fillSearchableReferral(page, field, locator, action.value);
      } else {
        // A long text is shortened at a sentence end, never cut in the middle of one.
        const topic = questionTopic(field.label, field.context, field);
        const value = action.preserveFullValue
          ? String(action.value ?? '')
          : topic === 'phone'
            ? formatPhoneForField(action.value, {
              maxLength: field.maxLength,
              digitsOnly: phoneFieldRequiresDigitsOnly(field, errors),
              ...separatePhonePrefixMetadata(field, fields, action.value),
            })
            : (field.inputType === 'number' || /^(?:numeric|decimal)$/i.test(String(field.inputMode || '')))
              ? fitToLength(numericInputValue(action.value) || action.value, field.maxLength)
              : fitToLength(action.value, field.maxLength);
        if (action.preserveFullValue && Number.isFinite(field.maxLength) && field.maxLength > 0
          && value.length > field.maxLength && typeof locator?.evaluate === 'function') {
          // Some portal login inputs (e.g. Umantis #input_UserName maxlength="50") clamp client
          // typing shorter than the address stored at registration; raise the DOM cap so the full
          // login email reaches the backend unchanged.
          await locator.evaluate((element, required) => {
            const limit = Number(element?.getAttribute?.('maxlength'));
            if (Number.isFinite(limit) && limit > 0 && limit < required) {
              element.setAttribute('maxlength', String(required));
            }
          }, value.length).catch(() => {});
        }
        if (usual('text')) await fillText(locator, value);
        else await fillTextByMethod(locator, value, method, { timeout: ACTION_TIMEOUT_MS, typeDelay: TYPE_DELAY_MS });
        if (field.kind === 'text' && !['email', 'password'].includes(field.inputType)) await pickSuggestion(page, field, locator, action.value);
        // Fire blur on plain inputs so onBlur validators (e.g. Adecco Quick Apply phone check)
        // clear stale field errors and re-enable submission before the runner inspects buttons.
        if (!field.search && typeof locator?.blur === 'function') {
          await locator.blur({ timeout: 1000 }).catch(() => {});
        }
      }
      results.push({ fieldId: field.id, ok: true, ...(uploaded ? { files: uploaded } : {}), ...(method ? { method } : {}) });
    } catch (error) {
      const choiceEvidence = choiceObservation
        ? await choiceFailureEvidence({ page, fields, field, locator: choiceLocator, observation: choiceObservation }).catch(() => null) : null;
      const message = String(error?.message || error).slice(0, 120);
      const optionDiagnostics = /^option_/.test(message)
        ? { ...optionFailureDiagnostics(field), ...(Array.isArray(error?.suggestions) && error.suggestions.length ? { suggestions: error.suggestions.slice(0, 40) } : {}) }
        : null;
      results.push({ fieldId: field.id, ok: false, error: message, ...(method ? { method } : {}), ...(optionDiagnostics ? { optionDiagnostics } : {}), ...(choiceEvidence ? { choiceEvidence } : {}) });
    } finally {
      await choiceObservation?.original?.dispose?.().catch(() => {});
    }
    await pause();
  }
  return results;
}

export const NEXT_RE = /^(next|continue|weiter|avanti|continua|prosegui|suivant|continuer|nächst(?:e(?:r|s|n)?(?:\s+schritt)?)|save and continue|speichern und weiter|salva e continua|enregistrer et continuer|sauvegarder et continuer|guardar y continuar|proceed)\b/i;
// JOIN's review page ends with «Conferma e applica» (giro di prova 2026-10-01):
// "confirm and apply/send" in the four languages is the final click too, as
// the WHOLE label ("Conferma e applica filtro" is a filter, not a submission).
// SuccessFactors' application page sends with a bare «Bewerben» (Coop, 2026-10-02).
// Talentsoft/RhB uses the standalone German «Senden» for the final application.
// Talentsoft inserts the offer reference and title between «Ihre Bewerbung»
// and «wurde erfolgreich gesendet». The 240 limit counts JS UTF-16 code units.
// Stop at a sentence or an earlier verb
// so a refused send cannot borrow another application's success.
// A confirmation speaks to the candidate («Sie haben sich / Du hast dich
// erfolgreich beworben»): a page's prose about others never confirms (review of #10980).
export const SUBMIT_RE = /(submit|send application|apply now|^apply(?:\s+(?:now|online))?(?:\s+(?:for|to)\s+(?:this\s+)?(?:job|role|position|vacancy))?\W*$|^confirm and (apply|send|submit)\W*$|absenden|^senden$|^abschicken$|bewerbung (absenden|senden|abschicken|einreichen)|jetzt bewerben|^bewirb\s+dich(?:\s+jetzt)?(?:\s+(?:auf|für)\s+(?:diese[ns]?\s+)?(?:stelle|job|position))?\W*$|^(?:(?:auf|für)\s+(?:diese[ns]?\s+)?(?:stelle|job|position)\s+)?bewerben(?:\s+(?:auf|für)\s+(?:diese[ns]?\s+)?(?:stelle|job|position))?\W*$|^bestätigen und (bewerben|absenden|senden)\W*$|invia( la)? candidatura|^invia(?:re)?$|inoltra( la)? candidatura|^inoltra(?:re)?$|^candidati(?:\s+(?:ora|(?:per|a)\s+quest[ao]\s+(?:posizione|offerta|annuncio|lavoro)))?\W*$|^applica(?:\s+(?:ora|(?:per|a)\s+quest[ao]\s+(?:posizione|offerta|annuncio|lavoro)))?\W*$|^conferma e (applica|invia|inoltra|candidati)\W*$|envoyer( ma)? candidature|^envoyer$|(?<!continuer\s+[àa]\s+)\bpostuler\b|soumettre|^confirmer et (postuler|envoyer)\W*$)/i;
export const CONFIRM_RE = /(thank you (very much |so much )?for (your )?(?:application|applying)\b|many thanks for (your )?(?:application|applying)\b|thanks for applying|application (has been )?(received|submitted|sent)|we have received your application\b|you have successfully (?:applied|submitted (?:your )?application|sent (?:your )?application)|vielen dank für (ihre|deine) bewerbung|wir haben (ihre|deine) unterlagen erhalten|(ihre|deine) bewerbung (?:auf das stellenangebot (?:(?!\bwurde\b)[^.!?\r\n]){1,240} )?(ist )?(eingegangen|erhalten|wurde (erfolgreich )?(übermittelt|gesendet|eingereicht))|(?<=(?:^|[\n.!?✓✔✅])[\s"'«»“”‘’✓✔✅\uD800-\uDFFF,|·•›-]*(?:(?:home(?:page)?|pagina iniziale|pagina principale|(?:vai|passa|salta) al contenuto(?: principale)?|startseite|zum (?:haupt)?inhalt(?: springen)?|candidatura|bewerbung)(?:[\s,|·•›-]+(?:home(?:page)?|pagina iniziale|pagina principale|(?:vai|passa|salta) al contenuto(?: principale)?|startseite|zum (?:haupt)?inhalt(?: springen)?|candidatura|bewerbung)){0,2}|(?:grazie|perfetto|complimenti|congratulazioni|fatto|ottimo|danke|vielen dank|herzlichen glückwunsch|gratulation)(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ]+){0,2}\s*[,.!])?[\s"'«»“”‘’✓✔✅\uD800-\uDFFF,|·•›-]*)(?:ihre|deine) bewerbung wurde (?:erfolgreich )?(?:abgeschickt|abgesendet|versendet)\b(?![^.!?\n]*\?)|\b(sie haben sich|du hast dich) erfolgreich (auf [^.]{0,80} )?beworben|\bdu hast deine bewerbung erfolgreich (?:abgesendet|abgeschickt|gesendet|eingereicht|übermittelt)|grazie per (?:(?:la tua|la sua) candidatura\b|aver inviato (?:(?:la|la tua|la sua) )?candidatura\b|esserti candidat[oa]\b)|(?:la|ti|vi) ringraziamo per (?:la|l['’])\s*(?:(?:sua|tua|vostra)\s+)?candidatur\w*|candidatura (è stata )?(inviata|ricevuta)|abbiamo ricevuto (?:la )?(?:tua|sua|vostra) candidatura\b|(?:la|l['’])\s*(?:tua|sua|vostra) candidatura (?:è stata )?(?:correttamente )?(?:inoltrata|ricevuta|inviata)|(?<=(?:^|[\n.!?✓✔✅])[\s"'«»“”‘’✓✔✅\uD800-\uDFFF,|·•›-]*(?:(?:home(?:page)?|pagina iniziale|pagina principale|(?:vai|passa|salta) al contenuto(?: principale)?|startseite|zum (?:haupt)?inhalt(?: springen)?|candidatura|bewerbung)(?:[\s,|·•›-]+(?:home(?:page)?|pagina iniziale|pagina principale|(?:vai|passa|salta) al contenuto(?: principale)?|startseite|zum (?:haupt)?inhalt(?: springen)?|candidatura|bewerbung)){0,2}|(?:grazie|perfetto|complimenti|congratulazioni|fatto|ottimo|danke|vielen dank|herzlichen glückwunsch|gratulation)(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ]+){0,2}\s*[,.!])?[\s"'«»“”‘’✓✔✅\uD800-\uDFFF,|·•›-]*)la (?:tua|sua|vostra) domanda (?:è|e['’]) stata (?:correttamente |con successo )?(?:inviata|inoltrata|ricevuta|trasmessa)\b(?![^.!?\n]*\?)|ti sei candidat[oa] con successo|(?:hai|avete) inviato con successo (?:la )?(?:tua |vostra )?candidatura|merci pour votre candidature|votre candidature a (bien )?été (envoyée|reçue|transmise)|vous avez postulé avec succès|vous avez envoyé (?:votre )?candidature avec succès)/i;
// The portal itself says the application did NOT go (JOIN, giro di prova
// 2026-10-01: «Non siamo riusciti a inviare la tua candidatura. Riprova.»).
export const REFUSED_RE = /(non siamo riusciti a inviare la (tua|sua) candidatura|impossibile inviare la candidatura|we (couldn['’]?t|could not|were unable to) (submit|send) your application|your application could not be (submitted|sent)|(ihre|deine) bewerbung konnte nicht (gesendet|übermittelt|abgeschickt) werden|wir konnten (ihre|deine) bewerbung nicht (senden|übermitteln)|nous n['’]avons pas pu (envoyer|transmettre) votre candidature|votre candidature n['’]a pas pu être (envoyée|transmise))/i;
// SuccessFactors (Coop, 2026-10-03): «Bitte korrigieren Sie die folgenden Fehler.», «Anrede ist erforderlich».
export const VALIDATION_RE = /(this field is required|required field|is required|pflichtfeld|bitte (füllen|geben|korrigieren) sie|ist erforderlich|campo (obbligatorio|richiesto)|è obbligatori[oa]|correggi gli errori|indicare\s+(?:la\s+)?data\s+(?:nel|in)\s+formato\s+(?:indicato|corretto|richiesto)|inserire\s+(?:la\s+)?data\s+(?:nel|in)\s+formato\s+(?:indicato|corretto|richiesto)|date\s+(?:in|au)\s+(?:the\s+)?(?:indicated|specified|correct)\s+format|datum\s+im\s+(?:angegebenen|korrekten)\s+format|champ (obligatoire|requis)|est (obligatoire|requis)|corrigez les erreurs|please (fill|complete|enter|correct))/i;

/** Whether any line matching VALIDATION_RE appeared only after the final click (ignoring unchanged pre-submit legends like "* Champ obligatoire"). */
export function hasNewValidationText(text = '', preSubmitText = '') {
  const after = String(text || '');
  if (!VALIDATION_RE.test(after)) return false;
  if (!preSubmitText) return true;
  const previousLines = new Set(
    String(preSubmitText).split(/\r?\n/u).map((line) => line.replace(/\s+/gu, ' ').trim()).filter(Boolean),
  );
  return after.split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, ' ').trim())
    .some((line) => line && !previousLines.has(line) && VALIDATION_RE.test(line));
}

/**
 * First enabled button matching the pattern (a disabled one is returned only when asked). One of the page's
 * own before one of the site's header, navigation or footer (`chrome`, fields.mjs): of two «Sign In» the
 * form's link is the one meant, and the header's is pressed only when it is the only one.
 */
export function findButton(buttons, pattern, { includeDisabled = false } = {}) {
  const matching = buttons.filter((button) => pattern.test(button.text) && (includeDisabled || !button.disabled));
  return matching.find((button) => !button.chrome) || matching[0] || null;
}
