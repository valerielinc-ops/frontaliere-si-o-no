import { avatureProtocolMatches, readPortalProtocolInPage } from './protocol.mjs';
import { markStreetHouseNumberPairs } from './address-pair.mjs';
/**
 * Form-field discovery for the portal runner. `extractFieldsInPage` runs
 * inside the page (Playwright `evaluate`) and is self-contained on purpose.
 *
 * Label resolution: `label[for]`, `aria-labelledby`, `aria-label` and the
 * wrapping `<label>`, the technique of OfferOS (Apache-2.0, `labelInfo` in
 * apps/extension/src/lib/autofill/dom-fill.ts; no code taken); then, ours, the
 * fieldset legend / group question, placeholder and name. Each visible, enabled
 * control gets a stable `data-aa-id` so the filler can find it again after
 * React re-renders (career-ops quirk: never cache element handles).
 */

/* eslint-disable no-undef -- runs in the browser */
export function extractFieldsInPage({ channelType = '', includeHidden = false } = {}) {
  // Serialized from functions/src/lib/nativeQuestionText.js; parity is tested.
function nativeQuestionText(value, counter = null) {
  const text = String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!counter || !Number.isSafeInteger(counter.currentLength) || !Number.isSafeInteger(counter.maxLength)
    || counter.currentLength < 0 || counter.maxLength < 0) return text;
  const match = /^(\d{1,6})\s*\/\s*(\d{1,6})\s*(Zeichen|characters?|chars?|caratteri|caract[eè]res)$/iu.exec(text);
  return match && Number(match[1]) === counter.currentLength && Number(match[2]) === counter.maxLength
    ? `max ${counter.maxLength} ${match[3]}` : text;
}
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  // Some SPA wizards reuse the same URL and control ids for every step. Keep
  // the portal's explicit step markers in the snapshot so the runner can
  // distinguish a replaced wizard page from a redraw of the current one.
  const pageMarker = [...document.querySelectorAll('form, main, [role="main"]')].slice(0, 8).map((node) => {
    const attributes = ['id', 'data-page', 'data-step', 'data-testid', 'data-automation-id', 'aria-current']
      .map((attribute) => `${attribute}=${clean(node.getAttribute(attribute) || '')}`)
      .filter((item) => !item.endsWith('='));
    return `${node.tagName.toLowerCase()}${attributes.length ? `:${attributes.join(',')}` : ''}`;
  }).join('|');
  // Workday mounts its application wizard in an explicit, fieldless shell
  // before React has rendered the first question. Preserve that native mount
  // proof so the route-bound runner can distinguish loading from a wrong
  // posting without treating time alone as evidence.
  const workdayApplicationSurface = Boolean(document.querySelector('[data-automation-id="applyFlowPage"]'));
  // These identifiers are part of the control's own DOM contract. Read only
  // scalar attributes from the element itself: ancestor/global IDs are not
  // evidence for the question represented by this field.
  const semanticIdentifiers = (element) => ({
    controlId: clean(element.getAttribute('data-control-id') || ''),
    semanticId: clean(element.getAttribute('data-semantic-id') || ''),
  });
  const nativePlaceholderOption = (option, select, label) => {
    if (!select.required && String(select.getAttribute('aria-required') || '').toLowerCase() !== 'true') return false;
    if (!select.multiple && select.size <= 1 && select.options[0] === option
      && option.parentElement === select && option.value === '') {
      if (select.required) return true;
      // ARIA conveys that a field is required but does not, by itself, turn
      // an empty choice into a placeholder: "No preference" can be a valid
      // answer. Preserve the common ATS conventions that explicitly identify
      // a prompt, or repeat the field label in the empty option (for example
      // Umantis' `Land` option for the `Land` field).
      const optionClass = String(option.className || '');
      const explicitlyPrompt = option.hasAttribute('data-placeholder')
        || /(?:^|[\s_-])(?:placeholder|gf_placeholder|select-placeholder)(?:$|[\s_-])/i.test(optionClass);
      const normalized = value => clean(value).replace(/[\s:*]+$/g, '').toLocaleLowerCase();
      const labels = [
        ...(select.labels ? [...select.labels].map(node => node.textContent) : []),
        select.getAttribute('aria-label') || '',
        ...(String(select.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
          .map(id => select.ownerDocument?.getElementById(id)?.textContent || '')),
      ];
      const repeatsFieldLabel = labels.some(value => normalized(value) && normalized(value) === normalized(label));
      const conventionalPrompt = /^(?:choose|select|please select|no selection|seleziona(?:re)?|scegli(?:ere)?|bitte(?:\s+aus)?wählen|auswählen|sélectionner|choisir|aucune\s+(?:sélection|selection)|keine\s+auswahl)$/i.test(clean(label));
      return explicitlyPrompt || repeatsFieldLabel || conventionalPrompt;
    }
    return false;
  };
  const nativeOption = (option, select) => {
    const label = clean(option.textContent);
    return {
      value: option.value,
      label,
      ...(nativePlaceholderOption(option, select, label) ? { placeholder: true } : {}),
    };
  };
  const EMPTY_PICKLIST_RE = /^(bitte (aus)?wählen|please select|select|seleziona(re)?|sélectionne[rz]?|choisi(r|ssez)|aucune\s+(?:sélection|selection)(?:née|nee)?|keine\s+auswahl|no\s+selection|nothing\s+selected)\b/i;
  // The ATS classifier knows both vendor hosts and employer-branded
  // Jobs2Web routes. Keep this contract self-contained: this function is
  // evaluated in a page and is also rendered into the extension runner.
  const SUCCESS_FACTORS_HOST_RE = /(?:^|\.)(?:successfactors\.(?:com|eu|localhost)|sapsf\.(?:com|eu)|jobs\.sap\.com)$/i;
  const SUCCESS_FACTORS_ROUTE_RE = /\/talentcommunity\/apply(?:[/?#]|$)/i;
  const SUCCESS_FACTORS_URL_MARKER_RE = /(?:[?&#](?:ats|channel|portal)(?:=|%3d)(?:success[\s._-]?factors|sapsf)|[?&#]career_ns(?:=|%3d)job_application)(?:[&#]|$)/i;
  const SUCCESS_FACTORS_CHANNEL_RE = /^(?:success[\s._-]?factors|sapsf)$/i;
  const SUCCESS_FACTORS_CHANNEL_MARKER_SELECTOR = [
    '[data-aa-portal-channel~="successfactors" i]',
    '[data-aa-portal-channel~="sapsf" i]',
    '[data-ats~="successfactors" i]',
    '[data-ats~="sapsf" i]',
    '[data-channel~="successfactors" i]',
    '[data-channel~="sapsf" i]',
    '[data-portal~="successfactors" i]',
    '[data-portal~="sapsf" i]',
  ].join(', ');
  const isSuccessFactorsPage = (validatedChannelType = channelType) => {
    const location = window.location;
    const hostname = String(location?.hostname || '');
    const path = [location?.pathname, location?.search, location?.hash].filter(Boolean).join(' ');
    const channelMarker = [
      window.__frontalierePortalChannelType,
      document.documentElement?.getAttribute('data-aa-portal-channel'),
      document.documentElement?.getAttribute('data-ats'),
      document.body?.getAttribute('data-ats'),
      document.body?.getAttribute('data-channel'),
      document.body?.getAttribute('data-portal'),
    ].some((value) => String(value || '').split(/[\s,;|]+/).some((token) => SUCCESS_FACTORS_CHANNEL_RE.test(token)));
    return String(validatedChannelType).toLowerCase() === 'successfactors'
      || SUCCESS_FACTORS_HOST_RE.test(hostname)
      || SUCCESS_FACTORS_ROUTE_RE.test(path)
      || SUCCESS_FACTORS_URL_MARKER_RE.test(path)
      || channelMarker
      || Boolean(document.querySelector(SUCCESS_FACTORS_CHANNEL_MARKER_SELECTOR));
  };
  const idRefs = (value) => String(value || '').trim().split(/\s+/).filter(Boolean);
  const ownedListFor = (element) => {
    const owns = idRefs(element.getAttribute('aria-owns'));
    const controls = idRefs(element.getAttribute('aria-controls'));
    // Resolve every ARIA IDREF. A shared popup wrapper must not hide a
    // separate listbox named only in aria-owns; the role identifies the
    // effective option list.
    const refs = [...new Set([...controls, ...owns])];
    const nodes = refs.map((id) => document.getElementById(id)).filter(Boolean);
    const listboxes = [...new Set(nodes.flatMap((node) => [
      ...(node.getAttribute('role')?.toLowerCase() === 'listbox' ? [node] : []),
      ...node.querySelectorAll('[role="listbox"]'),
    ]))];
    const listbox = listboxes.length === 1 ? listboxes[0] : null;
    const target = listbox || nodes[0] || null;
    return {
      id: listbox?.id || target?.id || refs[0] || '',
      element: target,
      listbox: Boolean(listbox),
      ambiguous: listboxes.length > 1,
    };
  };
  // Personio marks a required field "Geschlecht* (erforderlich)" without the `required` attribute.
  const REQUIRED_LABEL = /\*|\b(?:erforderlich|pflichtfeld|required|mandatory|obbligatorio|obligatoire|obligatorisch)\b/i;
  const ariaRequiredToken = (element) => String(element.getAttribute('aria-required') || '').trim().toLowerCase();
  const hasAriaRequired = (element) => ariaRequiredToken(element) === 'true';
  // Ids a framework generates, which say nothing to the planner: React's
  // useId (":r3:", "_r_3_", "«r3»"), MUI's "mui-12", "input-7", hex ids.
  const GENERATED_ID_RE = /(^|[:_«])r_?[0-9a-z]{1,4}_?[:»]|_r_\d+_|^(mui|input|field|file|upload)[-_:]?\d+$|^[a-f0-9-]{16,}$/i;
  // What a person types into needs a box a person can see: a honeypot is drawn in a box of no size (Workday's
  // «beecatcher» is 1 px wide and a hundredth of a pixel tall) and a registration with it filled is dropped
  // without a word. A native checkbox, radio, select or file input is often hidden on purpose behind a
  // widget of its own, and keeps the rule it had.
  const MIN_TYPED_BOX_PX = 2;
  const typedInto = (element) => element.tagName === 'TEXTAREA'
    || (element.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'range', 'color', 'hidden'].includes((element.getAttribute('type') || 'text').toLowerCase()));
  const hiddenAncestor = (element, includeAriaHidden = true) => {
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (node.hasAttribute('hidden') || node.hasAttribute('inert')
        || (includeAriaHidden && node.getAttribute('aria-hidden')?.toLowerCase() === 'true')) return true;
      const ancestorStyle = window.getComputedStyle(node);
      if (ancestorStyle.display === 'none' || ['hidden', 'collapse'].includes(ancestorStyle.visibility)) return true;
    }
    return false;
  };
  const visible = (element) => {
    // Mounted background steps can retain layout boxes. Their controls must
    // not supply auth, cookie or candidate-question evidence for this step.
    if (element.closest('[hidden], [inert]') || hiddenAncestor(element, false)) return false;
    const style = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    // Keep a file input hidden only by its own styling: many portals pair it
    // with a visible upload button. A hidden wizard step is different; its
    // ancestor must keep the file out of the current page snapshot.
    if (element.type === 'file') return !hiddenAncestor(element);
    const min = typedInto(element) ? MIN_TYPED_BOX_PX : 0;
    const shown = !['hidden', 'collapse'].includes(style.visibility) && style.display !== 'none' && rect.width > 0 && rect.height > 0 && rect.width >= min && rect.height >= min;
    if (shown && typedInto(element) && Number.isFinite(rect.right) && Number.isFinite(rect.bottom)) {
      const offscreen = style.position === 'fixed'
        ? (rect.right <= -100 || rect.bottom <= -100)
        : (rect.right + (window.scrollX || 0) <= -100 || rect.bottom + (window.scrollY || 0) <= -100);
      if (offscreen) return false;
    }
    if (shown || !['checkbox', 'radio'].includes(element.type)) return shown;
    // Custom-styled checkbox/radio: the native input is hidden, its label is what people click.
    const label = (element.id && document.querySelector(`label[for="${CSS.escape(element.id)}"]`)) || element.closest('label');
    if (!label) return false;
    const labelRect = label.getBoundingClientRect();
    return labelRect.width > 0 && labelRect.height > 0;
  };
  // A small set of explicitly allowlisted public forms keeps every step
  // mounted and only swaps its layout box. The draft reader may inspect those
  // controls without interacting with them. A conditional step that the
  // portal actually hides remains out of the read-ahead contract: hidden,
  // aria-hidden, display:none, visibility:hidden, or visibility:collapse
  // ancestors are not proof that its questions are currently discoverable. Ordinary portal runs stay
  // visibility-scoped so stale steps and hidden traps are ignored.
  const mountedForReadAhead = (element) => {
    for (let node = element; node; node = node.parentElement) {
      if (node.hasAttribute('hidden') || node.hasAttribute('inert')
        || node.getAttribute('aria-hidden')?.toLowerCase() === 'true') return false;
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)) return false;
    }
    return true;
  };
  const readable = (element) => includeHidden ? mountedForReadAhead(element) : visible(element);
  const DIALOG_SELECTOR = 'dialog, [role="dialog"], [aria-modal="true"]';
  const COOKIE_MANAGE_CONSENT_RE = /^manage consent$/i;
  // A generic banner/modal marker is not a cookie manager. The bare
  // Yellowshark label is accepted only when the live ancestor carries a
  // cookie-specific manager identity as well as cookie copy; `cookie-consent`
  // is intentionally absent because application privacy sections reuse it.
  const COOKIE_MANAGER_SURFACE_RE = /\b(?:cookie[-_ ]?(?:banner|manager|policy|settings?|preferences?|notice|overlay|modal|dialog)|consent[-_ ]?manager|(?:onetrust|usercentrics|didomi|trustarc|cookiebot|quantcast|complianz|cmplz|iubenda|sourcepoint|cmpbox|sp_message|cky[-_ ]?consent|cookie[-_ ]?script))\b/i;
  // `cookie-consent` is also used for application privacy copy; the marker
  // alone is not evidence that a live cookie manager is covering the page.
  const COOKIE_ACTIVE_SURFACE_RE = /\b(?:banner|notice|overlay|modal|dialog)\b|\bcookie[-_ ]?(?:policy|manager)\b/i;
  const dialogIdFor = (element) => {
    const dialog = element.closest(DIALOG_SELECTOR);
    if (!dialog) return '';
    let id = dialog.getAttribute('data-aa-dialog-id');
    if (!id) {
      const counter = Number(document.documentElement.getAttribute('data-aa-dialog-counter') || 0) + 1;
      id = `d${counter}`;
      dialog.setAttribute('data-aa-dialog-id', id);
      document.documentElement.setAttribute('data-aa-dialog-counter', String(counter));
    }
    return id;
  };
  const dialogMeta = (element) => {
    const dialogId = dialogIdFor(element);
    return { dialog: Boolean(dialogId), dialogId };
  };
  const cookieSurfaceContainer = (element) => {
    const manageConsent = [
      element.innerText, element.textContent, element.getAttribute('aria-label'), element.getAttribute('title'),
    ].some(value => COOKIE_MANAGE_CONSENT_RE.test(String(value || '').replace(/\s+/g, ' ').trim()));
    for (let node = element.parentElement; node; node = node.parentElement) {
      // `role="banner"` is also the ARIA landmark of the site header: SBB's
      // SuccessFactors header carries it around a persistent
      // «Cookie-Einstellungen» link that outlives every consent choice. The
      // bare role still marks a banner surface, except on that persistent
      // header (a <header>, a node named `header`, or one holding the site
      // navigation). The node's id, class and label prove a banner either way.
      const role = String(node.getAttribute('role') || '').trim();
      const persistentHeaderLandmark = /^banner$/i.test(role) && (node.matches('header')
        || /(?:^|[\s_-])header(?:$|[\s_-])/i.test(`${node.id} ${typeof node.className === 'string' ? node.className : ''}`)
        || Boolean(node.querySelector('nav, [role="navigation"], [role="menubar"]')));
      const marker = [node.id, node.className, persistentHeaderLandmark ? '' : role, node.getAttribute('aria-label')]
        .filter(Boolean).join(' ');
      if (manageConsent && COOKIE_MANAGER_SURFACE_RE.test(marker)) {
        return { surface: node.matches(DIALOG_SELECTOR) ? 'dialog' : 'banner', node };
      }
      if (node.matches(DIALOG_SELECTOR)) {
        if (!manageConsent) return { surface: 'dialog', node };
        continue;
      }
      if (manageConsent) continue;
      if (COOKIE_ACTIVE_SURFACE_RE.test(marker)) return { surface: 'banner', node };
    }
    return { surface: '', node: null };
  };
  const cookieSurfaceFor = (element) => cookieSurfaceContainer(element).surface;
  const cookieContainerTextFor = (element) => {
    const { surface, node } = cookieSurfaceContainer(element);
    if (!surface || !node || node === document.body || node === document.documentElement
      || node.matches('main, [role="main"]') || node.querySelector('form, main, [role="main"]')) return '';
    const text = clean(node.innerText || node.textContent || '');
    return text && text.length <= 2400 ? text.slice(0, 600) : '';
  };
  // The site's own header, navigation and footer, around the page: a «Sign In» up there is the site's (on
  // Workday it opens a dialog over the page), not the link of the form below. A <footer> or a <header>
  // inside the form, a dialog or the page's main part belongs to it.
  const SITE_CHROME = 'header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"]';
  const PAGE_CONTENT = 'main, [role="main"], form, dialog, [role="dialog"], article, section';
  const inSiteChrome = (element) => {
    const chrome = element.closest(SITE_CHROME);
    return Boolean(chrome) && !chrome.closest(PAGE_CONTENT);
  };
  const textOf = (id) => {
    const node = id && document.getElementById(id);
    return node ? clean(node.innerText || node.textContent) : '';
  };
  const privacyFieldMetadata = (element, primaryLabel = '') => {
    const rawText = value => String(value || '').replace(/\s+/g, ' ').trim();
    const rawTextOf = id => {
      const node = id && document.getElementById(id);
      return node ? rawText(node.innerText || node.textContent) : '';
    };
    const zohoRow = element.closest('.crc-form-row:not(.crc-form-sec)');
    const zohoRowLabel = zohoRow && oneQuestionGroup(zohoRow, element)
      ? zohoRow.querySelector(':scope > label.crm-from-label')
      : null;
    const zohoLyteHost = element.closest('lyte-checkbox.lyteCheckboxEmptyLabel');
    const isZohoEmptyLyteReference = id => {
      if (!zohoRowLabel || !zohoLyteHost || !rawText(zohoRowLabel.innerText || zohoRowLabel.textContent)) return false;
      const nodes = [...document.querySelectorAll('[id]')].filter(node => node.id === id);
      return nodes.length === 1 && zohoLyteHost.contains(nodes[0]) && nodes[0].hasAttribute('lyte-label')
        && !rawText(nodes[0].innerText || nodes[0].textContent);
    };
    const referenceAttributes = ['aria-labelledby', 'aria-describedby', 'aria-details'];
    const referenceIds = referenceAttributes.flatMap(attribute => (element.getAttribute(attribute) || '').split(/\s+/).filter(Boolean));
    const unresolvedReference = referenceIds.some(id => !document.getElementById(id));
    const emptyReference = referenceIds.some(id => {
      const node = document.getElementById(id);
      return Boolean(node) && !rawText(node.innerText || node.textContent) && !isZohoEmptyLyteReference(id);
    });
    const ariaLabelText = rawText(element.getAttribute('aria-label') || '');
    const ariaDescriptionText = rawText(element.getAttribute('aria-description') || '');
    const titleText = rawText(element.getAttribute('title') || '');
    const placeholderText = rawText(element.getAttribute('placeholder') || '');
    const ariaLabel = clean(ariaLabelText);
    const ariaDescription = clean(ariaDescriptionText);
    const title = clean(titleText);
    const placeholder = clean(placeholderText);
    const zohoTooltipTexts = zohoRowLabel
      ? [...zohoRowLabel.querySelectorAll('rec-form-tooltip [aria-label]')]
        .map(node => rawText(node.getAttribute('aria-label') || ''))
        .filter(Boolean)
      : [];
    const descriptionTexts = [
      ...['aria-describedby', 'aria-details'].flatMap(attribute =>
        (element.getAttribute(attribute) || '').split(/\s+/).filter(Boolean).map(rawTextOf)),
      ...zohoTooltipTexts,
    ].filter(Boolean);
    const description = descriptionTexts.join(' ');
    const associatedLabels = [...(element.labels || [])].map(node => rawText(node.innerText || node.textContent)).filter(Boolean);
    const references = referenceIds.map(rawTextOf);
    const allLabels = [
      primaryLabel,
      ...associatedLabels,
      ...references,
      ...zohoTooltipTexts,
      ariaLabelText, ariaDescriptionText, titleText, placeholderText,
    ].map(clean).filter(Boolean);
    const labels = [...new Set(allLabels)].slice(0, 12);
    // clean() truncates each string at 300 characters and the stored contract
    // caps labels at 12 entries. Preserve a fail-closed marker if either cap
    // could hide a contradictory control role from the consent guard.
    const privacyMetadataIncomplete = [primaryLabel, ...associatedLabels, ...references, ...zohoTooltipTexts,
      ariaLabelText, ariaDescriptionText, titleText, placeholderText].some(value => String(value || '').length >= 300)
      || description.length > 600 || allLabels.length > 12 || unresolvedReference || emptyReference;
    return {
      ...(ariaLabel ? { ariaLabel } : {}),
      ...(ariaDescription ? { ariaDescription } : {}),
      ...(title ? { title } : {}),
      ...(placeholder ? { placeholder } : {}),
      ...(description ? { description: description.slice(0, 600) } : {}),
      ...(labels.length ? { labels } : {}),
      ...(privacyMetadataIncomplete ? { privacyMetadataIncomplete: true } : {}),
    };
  };
  // Umantis places the shared question and required marker in the caption
  // column, separate from the individual option labels in the control column.
  // Zoho Recruit places them in `.crc-form-row` (`label.crm-from-label` + `.crc-form-field`).
  const QUESTION_GROUP_SELECTOR = '.form_content_row, .crc-form-row:not(.crc-form-sec), .formControl, fieldset, [role="group"], [role="radiogroup"], .field, .form-group, .application-question, li';
  const QUESTION_LABEL_SELECTOR = '.form_content_row > .form_content_left_boundary > .form_content_left, legend, .label, .question, h1, h2, h3, h4, [role="heading"], label, [class*="label"], [class*="question"], [class*="title"]';
  const DATE_QUESTION_SELECTOR = '[ui5-date-picker], [data-scope="date-picker"][data-part="root"]';
  const QUESTION_CONTROL_SELECTOR = `input, select, textarea, [role="combobox"], [role="radio"], [role="checkbox"], button[aria-haspopup="listbox"], [role="button"][aria-haspopup="listbox"], ${DATE_QUESTION_SELECTOR}`;
  // Unnamed option cards are one question only inside a pure, bounded list.
  // A heading or another control inside that list makes ownership ambiguous.
  const ariaRadioCluster = element => {
    if (element.tagName === 'INPUT' || !element.matches('[role="radio"]')) return null;
    const explicit = element.closest('[role="radiogroup"]');
    if (explicit) return explicit;
    const ownerSelector = `${QUESTION_GROUP_SELECTOR}, form, [role="form"], section, article, dialog, [role="region"], [role="dialog"], [role="tabpanel"], [aria-label], [aria-labelledby]`;
    const owner = element.parentElement?.closest(ownerSelector);
    const boundary = owner || element.closest('form') || element.ownerDocument.body;
    for (let node = element.parentElement; node; node = node.parentElement) {
      const controls = [...node.querySelectorAll(QUESTION_CONTROL_SELECTOR)].filter(control =>
        control.tagName !== 'INPUT' || !['hidden', 'submit', 'button', 'image', 'reset'].includes((control.getAttribute('type') || 'text').toLowerCase()));
      if (controls.length > 1) {
        return controls.every(control => control.tagName !== 'INPUT' && control.matches('[role="radio"]')
          && control.parentElement?.closest(ownerSelector) === owner)
          && !node.querySelector(QUESTION_LABEL_SELECTOR) ? node : null;
      }
      if (node === boundary) break;
    }
    return null;
  };
  // JazzHR submits a hidden questionnaire value while its checkbox has an
  // exact question/option key. The value alone never proves that relationship.
  const mirroredQuestionLabel = element => {
    if (!element.matches('input[type="checkbox"]') || !element.form) return null;
    const key = /^resumator-checkbox-(\d+)-(\d+)$/.exec(element.id);
    if (!key || element.name !== element.id) return null;
    const form = element.form, group = element.closest(QUESTION_GROUP_SELECTOR);
    const choices = [...form.querySelectorAll('input[type="checkbox"]')].filter(control =>
      new RegExp(`^resumator-checkbox-${key[1]}-`).test(control.id) || new RegExp(`^resumator-checkbox-${key[1]}-`).test(control.name));
    const hidden = [...form.querySelectorAll('input[type="hidden"]')].filter(control =>
      control.id === `resumator-questionnaire-q${key[1]}` || control.name === `resumator-questionnaire[${key[1]}]`);
    if (choices.length !== 1 || hidden.length !== 1) return null;
    const mirror = hidden[0];
    if (mirror.id !== `resumator-questionnaire-q${key[1]}` || mirror.name !== `resumator-questionnaire[${key[1]}]`
      || mirror.form !== form || mirror.closest(QUESTION_GROUP_SELECTOR) !== group) return null;
    const doc = element.ownerDocument;
    const refs = ['aria-labelledby', 'aria-describedby', 'aria-details']
      .flatMap(attribute => (element.getAttribute(attribute) || '').split(/\s+/).filter(Boolean));
    if (refs.some(id => !doc.getElementById(id))) return null;
    const ownNames = [...element.labels || []].map(label => label.textContent || '');
    ownNames.push(...refs.map(id => doc.getElementById(id).textContent || ''));
    for (const attribute of ['aria-label', 'aria-description', 'title', 'placeholder']) {
      if (element.getAttribute(attribute)) ownNames.push(element.getAttribute(attribute));
    }
    if (!ownNames.length || ownNames.some(text => !/^(?:i )?(?:agree|accept)[.!]?$/i.test(String(text).replace(/\s+/g, ' ').trim()))) return null;
    if ([...doc.querySelectorAll('[id]')].filter(node => node.id === mirror.id).length !== 1
      || [...doc.querySelectorAll('[id]')].filter(node => node.id === element.id).length !== 1) return null;
    const labels = [...doc.querySelectorAll('label[for]')].filter(label => label.getAttribute('for') === mirror.id);
    const label = labels.length === 1 && labels[0];
    return label && label.closest('form') === form && label.closest(QUESTION_GROUP_SELECTOR) === group
      && !label.querySelector(QUESTION_CONTROL_SELECTOR) && String(label.textContent || '').trim() ? label : null;
  };
  const questionControls = group => {
    const nodes = [...(group?.querySelectorAll(QUESTION_CONTROL_SELECTOR) || [])];
    const labelledHidden = new Set();
    const hiddenTargets = [...(group?.ownerDocument.querySelectorAll('input[type="hidden"][id]') || [])];
    for (const label of group?.querySelectorAll('label[for]') || []) {
      if (label.control?.matches(QUESTION_CONTROL_SELECTOR)) nodes.push(label.control);
      if (!label.getAttribute('for') || !String(label.textContent || '').trim()) continue;
      // A hidden input is not labelable in the DOM API. Resolve every exact
      // target instead of treating label.control === null as no other owner.
      for (const target of hiddenTargets.filter(control => control.id === label.getAttribute('for'))) {
        labelledHidden.add(target);
        nodes.push(target);
      }
    }
    return [...new Set(nodes
      .filter(control => control.tagName !== 'INPUT'
        || labelledHidden.has(control) || !['hidden', 'submit', 'button', 'image', 'reset'].includes((control.getAttribute('type') || 'text').toLowerCase()))
      .map(control => {
        if (labelledHidden.has(control)) {
          const linked = [...(control.form?.querySelectorAll('input[type="checkbox"]') || [])]
            .filter(choice => mirroredQuestionLabel(choice)?.getAttribute('for') === control.id);
          return linked.length === 1 ? linked[0] : control;
        }
        const widget = control.closest(`${DATE_QUESTION_SELECTOR}, [role="radiogroup"]`) || ariaRadioCluster(control);
        if (widget) return widget;
        const nativeId = control.matches('.ui-selectmenu-button[role="combobox"]') && control.id.endsWith('-button') ? control.id.slice(0, -7) : '';
        const native = nativeId && control.ownerDocument.getElementById(nativeId);
        if (native?.tagName === 'SELECT' && control.getAttribute('aria-owns') === `${nativeId}-menu`) return native;
        const previous = control.previousElementSibling;
        if (control.classList.contains('ui-multiselect') && previous?.tagName === 'SELECT' && previous.id
          && previous.getAttribute('aria-labelledby') && previous.getAttribute('aria-labelledby') === control.getAttribute('aria-labelledby')) return previous;
        return control;
      }))];
  };
  const oneQuestionGroup = (group, element) => {
    const controls = questionControls(group);
    return controls.length === 1 || controls.length > 0 && controls.every(control =>
      control.matches('input[type="radio"], [role="radio"]') && (group.matches('[role="radiogroup"]')
        || control.matches('input[type="radio"]') && Boolean(element.name) && control.name === element.name));
  };
  const hasSingleQuestionContext = (element, group) => oneQuestionGroup(
    group || element.form || element.closest('form') || element.ownerDocument.body, element);
  const ownedGroupLabels = (group, selector, element) => {
    const oneQuestion = oneQuestionGroup(group, element);
    return [...(group?.querySelectorAll(selector) || [])].filter(label => {
      const owner = label.closest('label') || label;
      const linked = [...owner.querySelectorAll('label[for]'), ...(owner.matches('label[for]') ? [owner] : [])];
      return label.closest(QUESTION_GROUP_SELECTOR) === group && !owner.contains(element)
        && questionControls(owner).length === 0
        && linked.every(node => Boolean(element.id) && node.getAttribute('for') === element.id)
        && (linked.length > 0 || oneQuestion);
    });
  };
  const fileCaptionText = (node, element, source = node) => {
    const text = node?.innerText || node?.textContent || '';
    // Workable upload icons contain SVG fallback copy. It is not a field
    // label, even when textContent exposes it inside an ARIA reference.
    if (element?.type !== 'file' || !source?.matches
      || !(source.closest('svg') || source.querySelector('svg'))) return text;
    return text.replace(/\bSVGs not supported by this browser\.?/gi, '');
  };
  const accessibleDescriptionFor = (element) => {
    const values = [];
    const direct = clean(element.getAttribute('aria-description'));
    if (direct) values.push(direct);
    let ambiguous = false;
    for (const id of ['aria-describedby', 'aria-details'].flatMap(attribute =>
      (element.getAttribute(attribute) || '').split(/\s+/).filter(Boolean))) {
      const nodes = [...document.querySelectorAll('[id]')].filter(node => node.id === id);
      if (nodes.length !== 1) {
        ambiguous = true;
        continue;
      }
      const source = nodes[0];
      const text = clean(fileCaptionText(source, element));
      // An empty result from removing known SVG fallback is not a missing reference.
      if (!text && clean(source.innerText || source.textContent)) continue;
      if (!text) ambiguous = true;
      else values.push(text);
    }
    return { text: [...new Set(values)].join(' '), ambiguous };
  };
  // A few SuccessFactors tenants put the password visibility toggle inside
  // the label. Its button name is an action, not part of the field caption;
  // keeping it in the caption hides the password words from the semantic
  // classifier when the control is temporarily rendered as `type=text`.
  const captionTextWithoutInteractiveControls = (node, element) => {
    if (!node) return '';
    const clone = typeof node.cloneNode === 'function' ? node.cloneNode(true) : null;
    if (!clone) return nativeQuestionText(fileCaptionText(node, element));
    for (const control of clone.querySelectorAll?.('button, [role="button"]') || []) control.remove();
    return nativeQuestionText(fileCaptionText(clone, element, node));
  };
  // Only a counter leaf belonging unambiguously to this control may lose
  // its live numerator. Requirements containing ratios remain literal text.
  const captionText = (node, element) => {
    let text = captionTextWithoutInteractiveControls(node, element);
    const maximum = element?.getAttribute('maxlength');
    if (!node || !element || !/^\d{1,6}$/.test(maximum || '') || typeof element.value !== 'string') return text;
    const unique = id => [...document.querySelectorAll('[id]')].filter(candidate => candidate.id === id).length === 1;
    const direct = node.matches('label') && questionControls(node).every(control => control === element)
      && ((node.control === element && element.id && unique(element.id))
      || node.contains(element) && questionControls(node).length === 1);
    const referenced = node.id && unique(node.id) && (element.getAttribute('aria-labelledby') || '').split(/\s+/).includes(node.id)
      && [...document.querySelectorAll('[aria-labelledby]')].filter(candidate =>
        (candidate.getAttribute('aria-labelledby') || '').split(/\s+/).includes(node.id)).every(candidate => candidate === element);
    if (!direct && !referenced) return text;
    const counter = { currentLength: element.value.length, maxLength: Number(maximum) };
    for (const leaf of node.querySelectorAll('span, output, [role="status"], [aria-live]')) {
      if (leaf.children.length || leaf.closest('[hidden], [aria-hidden="true"]')) continue;
      const style = window.getComputedStyle(leaf);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const raw = nativeQuestionText(leaf.innerText || leaf.textContent || '');
      const canonical = nativeQuestionText(raw, counter);
      if (!raw || canonical === raw || text.indexOf(raw) !== text.lastIndexOf(raw)) continue;
      text = nativeQuestionText(text.replace(raw, ` ${canonical} `));
    }
    return nativeQuestionText(text);
  };
  const labelFor = (element) => {
    const mirrorLabel = mirroredQuestionLabel(element);
    if (mirrorLabel) return clean(captionText(mirrorLabel, element));
    if (element.id) {
      const direct = document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
      const directText = direct && clean(captionText(direct, element));
      if (directText) return directText;
    }
    const labelledBy = (element.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => {
      const nodes = [...document.querySelectorAll('[id]')].filter(node => node.id === id);
      return nodes.length === 1 ? clean(captionText(nodes[0], element)) : '';
    }).filter(Boolean).join(' ');
    if (labelledBy) return labelledBy;
    const ariaLabel = clean(element.getAttribute('aria-label'));
    if (ariaLabel) return ariaLabel;
    const wrapping = element.closest('label');
    const wrappingText = wrapping && clean(captionText(wrapping, element));
    if (wrappingText) return wrappingText;
    const group = element.closest(QUESTION_GROUP_SELECTOR);
    for (const legend of ownedGroupLabels(group, QUESTION_LABEL_SELECTOR, element)) {
      const legendText = !legend.contains(element) && clean(captionText(legend, element));
      if (legendText) return legendText;
    }
    const accessibleDescription = accessibleDescriptionFor(element);
    // An unresolved accessible reference is not evidence for a nearby name or
    // generated id. Keep the question unknown until the live form can be read.
    if (accessibleDescription.ambiguous) return '';
    if (accessibleDescription.text) return accessibleDescription.text;
    const placeholder = element.getAttribute('placeholder');
    if (placeholder) return clean(placeholder);
    const ownContext = hasSingleQuestionContext(element, group);
    // Last resort: the closest container's own text before the control.
    const container = element.closest('li, .field, .form-group, [class*="question"], [class*="field"]');
    const text = container && ownContext && (!group || container === group || container.closest(QUESTION_GROUP_SELECTOR) === group)
      ? clean((element.type === 'file' ? fileCaptionText(container, element) : container.innerText || '').split('\n')[0]) : '';
    if (text) return text;
    if (element.type === 'file') {
      const uploadWrap = element.closest('.upload-field, .forms-item, .field, .form-group, li');
      if (uploadWrap && uploadWrap.querySelectorAll('input[type="file"]').length === 1
        && uploadWrap.querySelectorAll('select, textarea, input:not([type="hidden"]):not([type="file"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"])').length === 0) {
        const hiddenIds = [...uploadWrap.querySelectorAll('input[type="hidden"][id]')].map(node => node.id).filter(Boolean);
        for (const hiddenId of hiddenIds) {
          const scope = element.form || document;
          const hiddenLabels = [...scope.querySelectorAll(`label[for="${CSS.escape(hiddenId)}"]`)];
          const hiddenLabel = hiddenLabels.length === 1 && uploadWrap.contains(hiddenLabels[0]) ? hiddenLabels[0] : null;
          const hiddenText = hiddenLabel && clean(captionText(hiddenLabel, element));
          if (hiddenText) return hiddenText;
        }
      }
    }
    const autocompleteToken = clean(element.getAttribute('autocomplete') || '').split(/\s+/).at(-1);
    if (autocompleteToken === 'address-level2' || autocompleteToken === 'postal-code') {
      const fieldWrap = element.closest('.forms-item, .field, .form-group, fieldset, li');
      const wrapLabels = fieldWrap ? [...fieldWrap.querySelectorAll('label')] : [];
      if (wrapLabels.length === 1) {
        const rawWrapText = clean(captionText(wrapLabels[0], element));
        if (rawWrapText.includes('/')) {
          const requiredSuffix = /\*\s*$/.test(rawWrapText) ? ' *' : '';
          const partMatcher = autocompleteToken === 'address-level2'
            ? /^(?:city|town|citt[àa]|comune|localit[àa]|ville|stadt|ort|wohnort)$/i
            : /^(?:zip(?:\s*code)?|post\s*code|postal\s*code|cap|code\s*postal|plz|npa)$/i;
          const part = rawWrapText.replace(/\s*\*+\s*$/, '').split('/').map(s => s.trim()).find(s => partMatcher.test(s));
          if (part) return `${part}${requiredSuffix}`;
        }
      }
    }
    // The first of name and id that is not generated ("input-7" never hides "email-address").
    const names = [element.getAttribute('name'), element.id].map(clean).filter(Boolean);
    const technical = names.find((value) => !GENERATED_ID_RE.test(value));
    if (technical) return technical;
    const isolatedContext = ownContext && hasSingleQuestionContext(element);
    const isDatePicker = Boolean(element.closest(DATE_QUESTION_SELECTOR));
    const zone = isDatePicker ? '' : zoneText(element);
    if (zone) {
      // A file drop zone can be the only control in its own question even when
      // the page has other fields. For sibling questions, the local text is
      // enough and a document-wide heading would name both fields alike.
      const heading = element.type === 'file' || isolatedContext ? headingBefore(element) : '';
      return [...new Set([heading, zone].filter(Boolean))].join(' · ') || names[0] || '';
    }
    if (!isolatedContext) return names[0] || '';
    // A section heading can name an isolated field only when it reads like a
    // question or field caption, not a generic instruction for the whole form.
    const heading = headingBefore(element);
    return heading && isQuestionLabelText(heading) ? heading : names[0] || '';
  };
  const hasRequiredMarker = (element, labelText) => {
    if (element.hasAttribute('data-required')) return true;
    const labels = new Set();
    const mirrorLabel = mirroredQuestionLabel(element);
    if (mirrorLabel) labels.add(mirrorLabel);
    for (const label of element.labels || []) labels.add(label);
    const direct = element.id && document.querySelector(`label[for="${CSS.escape(element.id)}"]`);
    if (direct) labels.add(direct);
    const wrapping = element.closest('label');
    if (wrapping) labels.add(wrapping);
    for (const id of (element.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) {
      const node = document.getElementById(id);
      if (node) labels.add(node);
    }
    const group = element.closest(QUESTION_GROUP_SELECTOR);
    // Umantis can put the required marker in the caption column while
    // the single control within the row carries its own label.
    const umantisMarker = group?.matches('.form_content_row')
      && group.querySelector(':scope > .form_content_left_boundary > .form_content_left > .form_content_label_mustsign');
    if (umantisMarker && clean(umantisMarker.textContent) === '*' && oneQuestionGroup(group, element)) return true;
    const REQUIRED_MARKER_ONLY = /^(?:\*|\(?\s*(?:erforderlich|pflichtfeld|required|mandatory|obbligatorio|obligatoire|obligatorisch)\s*\)?)$/i;
    const singleGroup = Boolean(group && oneQuestionGroup(group, element));
    for (const groupLabel of ownedGroupLabels(group, QUESTION_LABEL_SELECTOR, element)) {
      if (groupLabel.contains(element)) continue;
      const text = clean(groupLabel.innerText || groupLabel.textContent);
      if (text === labelText || (singleGroup && REQUIRED_MARKER_ONLY.test(text))) labels.add(groupLabel);
    }
    const marker = (node, adjacent = false) => {
      if (node.nodeType === 1 && (node.hasAttribute('data-required') || hasAriaRequired(node))) return true;
      const text = clean(node.innerText || node.textContent);
      const className = String(node.className?.baseVal || node.className || '');
      const inline = node.nodeType === 3 || /^(abbr|b|em|i|small|span|strong|sup)$/i.test(node.tagName || '');
      let pseudo = '';
      try {
        pseudo = `${window.getComputedStyle(node, '::before').content} ${window.getComputedStyle(node, '::after').content}`;
      } catch {
        // Some portal-owned nodes do not expose computed styles.
      }
      return (adjacent ? inline && REQUIRED_MARKER_ONLY.test(text) : REQUIRED_LABEL.test(text))
        || (inline || !adjacent) && /required|mandatory|pflichtfeld/i.test(className)
        || (inline || !adjacent) && /\*/.test(pseudo.replace(/["']/g, ''));
    };
    if ([...labels].some((node) => marker(node))) return true;
    return [...labels].some((label) => ['previousSibling', 'nextSibling'].some((direction) => {
      let sibling = label[direction];
      while (sibling?.nodeType === 3 && !clean(sibling.textContent)) sibling = sibling[direction];
      return Boolean(sibling && marker(sibling, true));
    }));
  };
  const hasRequiredControlSignal = (element, labelText) =>
    element.required || hasAriaRequired(element) || element.hasAttribute('data-required')
      || Boolean(element.closest('lyte-checkbox.mandatoryField'))
      || hasRequiredMarker(element, labelText ?? labelFor(element));
  const SITE_SEARCH_TEXT_RE = /\b(?:search|suche|suchen|find(?:en)?|recherche|rechercher|cerca|buscar|busca|query)\b/i;
  const hasSiteSearchIdentity = (element) => [
    element.getAttribute('type'),
    element.getAttribute('name'),
    element.id,
    element.getAttribute('aria-label'),
    element.getAttribute('placeholder'),
    labelFor(element),
  ].some((value) => /^(?:q|as_q)$/i.test(clean(value)) || SITE_SEARCH_TEXT_RE.test(String(value || '')));
  const SITE_MARKETING_TEXT_RE = /\b(?:newsletter|subscribe|subscription|mailing\s+list|marketing|job[- ]?alert|stellenalarm|jobbenachrichtigung|abonn(?:e|é)|notizie|avviso\s+(?:di\s+)?lavoro|alerte\s+(?:emploi|offre))\b/iu;
  const applicationFormFor = (element) => element.form || element.closest('form, [role="form"]');
  const siteMarketingIdentity = (element) => [
    element.getAttribute('name'),
    element.id,
    element.getAttribute('aria-label'),
    element.getAttribute('placeholder'),
    labelFor(element),
    element.form?.getAttribute('aria-label'),
    element.form?.getAttribute('name'),
    element.form?.id,
    element.innerText || element.textContent,
    element.form?.innerText || element.form?.textContent,
  ].filter(Boolean).join(' ');
  const isSiteMarketingControl = (element) => inSiteChrome(element)
    && !hasRequiredControlSignal(element)
    && SITE_MARKETING_TEXT_RE.test(siteMarketingIdentity(element));
  const isSiteSearchForm = (form) => {
    if (!form) return false;
    if (form.getAttribute('role') === 'search' || form.closest('[role="search"]')) return true;
    return [...form.querySelectorAll('input')].some((element) => {
      const name = element.getAttribute('name') || '';
      const id = element.id || '';
      return element.getAttribute('type')?.toLowerCase() === 'search'
        || /^(?:q|as_q|search|query)$/i.test(name)
        || /(?:global|site)[-_]?(?:query|search)|(?:^|[-_])search(?:[-_]|$)/i.test(id);
    });
  };
  const isApplicationOwnedControl = (element) => {
    if (isSiteMarketingControl(element)) return false;
    if (hasRequiredControlSignal(element)) return true;
    const form = applicationFormFor(element);
    if (form && !isSiteSearchForm(form)) return true;
    return element.matches('button[type="submit"], input[type="submit"]') && !isSiteSearchForm(form);
  };
  const SITE_LANGUAGE_LABEL_RE = /^(?:language|lingua|langue|sprache|idioma|sprachauswahl)(?:\s+(?:selector|menu|select))?\s*[:*]?$/i;
  const SITE_LANGUAGE_MACHINE_RE = /^language(?:[-_:]?(?:dropdown|selector|menu))$/i;
  const siteLanguageMachineIdentity = (element) => [
    element.id,
    element.getAttribute('name'),
    element.getAttribute('data-automation-id'),
    element.getAttribute('data-testid'),
  ].some((value) => SITE_LANGUAGE_MACHINE_RE.test(clean(value)));
  const isSiteLanguageControl = (element) => {
    const tag = element.tagName.toLowerCase();
    const buttonLike = tag === 'button' || element.getAttribute('role') === 'button';
    const label = clean(labelFor(element) || (buttonLike
      ? element.innerText || element.textContent || element.getAttribute('aria-label') || element.getAttribute('title')
      : '')).normalize('NFKC');
    const machineLanguageControl = siteLanguageMachineIdentity(element);
    const nativeLanguageSelect = tag === 'select' && (inSiteChrome(element)
      || (machineLanguageControl && !applicationFormFor(element)));
    // Some employer shells render the language menu in the page content
    // rather than inside a header/nav landmark. An unowned button with an
    // exact language label is still site chrome; a button in an application
    // form remains candidate-owned through the form guard below.
    const ownerlessLanguageButton = buttonLike && !applicationFormFor(element);
    // Native language selectors are sometimes wrapped in a header form. That
    // form makes isApplicationOwnedControl true, although the select remains
    // site chrome rather than an application question. Required controls keep
    // the application-owned precedence even when placed in a header/footer.
    if ((!nativeLanguageSelect && !ownerlessLanguageButton)
      || (!SITE_LANGUAGE_LABEL_RE.test(label) && !machineLanguageControl)
      || hasRequiredControlSignal(element, label)) return false;
    return true;
  };
  const SITE_THEME_CONTROL_RE = /\b(?:dark|light|theme|contrast|tema|modalit[aà]|modus|mode\s+(?:sombre|clair|dunkel|hell))\b/iu;
  const SITE_THEME_ICON_RE = /^(?:🌙|☾|☽|🌛|🌜|☀️?|🌞)$/u;
  const isSiteThemeControl = (element) => {
    const tag = element.tagName.toLowerCase();
    const buttonLike = tag === 'button' || element.getAttribute('role') === 'button';
    if (!buttonLike || applicationFormFor(element) || hasRequiredControlSignal(element)) return false;
    const identity = [
      element.id,
      element.getAttribute('name'),
      element.getAttribute('aria-label'),
      element.getAttribute('title'),
      element.getAttribute('data-automation-id'),
      element.getAttribute('data-testid'),
      element.getAttribute('class'),
    ].filter(Boolean).join(' ');
    const visibleName = clean(element.innerText || element.textContent || '');
    return SITE_THEME_CONTROL_RE.test(identity) || SITE_THEME_ICON_RE.test(visibleName);
  };
  const isSiteMarketingField = (element) => {
    if (!inSiteChrome(element) || hasRequiredControlSignal(element)) return false;
    const form = applicationFormFor(element);
    const surface = [
      form?.id,
      form?.className,
      form?.getAttribute('aria-label'),
      form?.innerText || form?.textContent,
      element.getAttribute('name'),
      element.id,
      element.getAttribute('placeholder'),
      labelFor(element),
    ].filter(Boolean).join(' ');
    return SITE_MARKETING_TEXT_RE.test(surface);
  };
  const isSiteChromeControl = (element) => isSiteLanguageControl(element) || isSiteThemeControl(element)
    || isSiteMarketingField(element)
    || (inSiteChrome(element) && !isApplicationOwnedControl(element));
  const isSiteGlobalSearchField = (element) => {
    if (element.getAttribute('data-uxi-widget-type') === 'selectinput') return false;
    const inSearchLandmark = Boolean(element.closest('[role="search"]'));
    return (inSiteChrome(element) || inSearchLandmark)
      && hasSiteSearchIdentity(element)
      && !isApplicationOwnedControl(element);
  };
  // Classic portals sometimes put the checkbox name in the input's label
  // position and leave the human sentence as an adjacent text node (for
  // example: <input name="agbs_check"> Accetto ...). Keep that sentence in
  // the field metadata so the planner can distinguish application consent
  // from a marketing opt-in without knowing the portal's field name.
  const TECHNICAL_CHECKBOX_LABEL_RE = /^(?:agbs?|privacy|consent|terms?)(?:[_:-](?:check|checkbox|box|accept))?$/i;
  const nodeText = (node) => {
    if (!node || node.nodeType === 3) return clean(node?.textContent || '');
    if (node.nodeType !== 1 || node.matches('input, select, textarea, button, script, style')) return '';
    return clean(node.innerText || node.textContent || '');
  };
  const adjacentCheckboxText = (element) => {
    const parent = element.parentElement;
    if (!parent) return '';
    const nodes = [...parent.childNodes];
    const index = nodes.indexOf(element);
    return clean([...nodes.slice(index + 1), ...nodes.slice(0, index)]
      .map(nodeText)
      .filter(Boolean)
      .join(' '));
  };
  const checkboxLabelFor = (element) => {
    const label = labelFor(element);
    if (element.type !== 'checkbox' || (label && !TECHNICAL_CHECKBOX_LABEL_RE.test(label))) return label;
    const nearby = [
      adjacentCheckboxText(element),
      ...['td', 'li', '.field', '.form-group', '.application-question', 'p']
        .map((selector) => element.closest(selector))
        .map((scope) => clean(scope?.innerText || scope?.textContent || '')),
    ];
    return nearby.find((text) => text && text !== label && text.length <= 300 && !GENERATED_ID_RE.test(text)) || label;
  };
  // Preserve the narrow case where the control's associated native label is
  // empty and its own fieldset legend supplies the readable consent text.
  const hasEmptyNativeLabelWithOwnedLegend = (element, label) => {
    if (element.type !== 'checkbox' || !label) return false;
    const associatedLabels = [...(element.labels || [])];
    if (!associatedLabels.length || associatedLabels.some(node => clean(captionText(node, element)))) return false;
    const group = element.closest(QUESTION_GROUP_SELECTOR);
    return ownedGroupLabels(group, QUESTION_LABEL_SELECTOR, element).some(node => node.tagName === 'LEGEND'
      && !node.contains(element) && clean(node.innerText || node.textContent) === label);
  };
  // A heading of another step a portal keeps in the page, hidden, names nothing.
  const shown = (node) => {
    if (node.closest('[hidden], [aria-hidden="true"]')) return false;
    const style = window.getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  // Node.DOCUMENT_POSITION_FOLLOWING, without relying on the global Node.
  const FOLLOWING = 4;
  // A heading inside another section of the page (a step, a dialog, a tab
  // the field is not in) names nothing in this one.
  const SECTIONS = 'section, article, fieldset, dialog, [role="dialog"], [role="tabpanel"], [role="region"]';
  const headingBefore = (element) => {
    let found = '';
    for (const heading of document.querySelectorAll('h1, h2, h3, h4, legend')) {
      const section = heading.closest(SECTIONS);
      if (section && !section.contains(element)) continue;
      // eslint-disable-next-line no-bitwise
      if ((heading.compareDocumentPosition(element) & FOLLOWING) && shown(heading)) found = clean(captionText(heading, element));
    }
    return found;
  };
  // A few ATSes use a bare label such as «CAP». Preserve the nearest named
  // section/heading so the planner can distinguish residence from work-history
  // fields without guessing from the label alone.
  const sectionContext = (element) => {
    const parts = [];
    const section = element.closest('fieldset, section, article, [role="tabpanel"], [role="region"], [role="group"], [role="radiogroup"]');
    if (section) {
      parts.push(section.getAttribute('aria-label') || '');
      parts.push(textOf(section.getAttribute('aria-labelledby')));
      const legend = section.querySelector('legend');
      if (legend) parts.push(clean(legend.innerText || legend.textContent));
      // Rexx/Ticino puts «Indirizzo» and «CAP» in sibling labels under the
      // generic «Dati anagrafici» legend. Labels carry field semantics but no
      // candidate values, so they are safe context for the classifier.
      parts.push([...section.querySelectorAll('label')].map((label) => captionText(label, label.control || element)).filter(Boolean).join(' · '));
    }
    parts.push(headingBefore(element));
    return [...new Set(parts.map(clean).filter(Boolean))].join(' · ').slice(0, 240);
  };
  // A few ATSes put the sole form after its caption instead of wrapping both
  // in a semantic section. Trust only an explicit personal/contact heading;
  // generic page headings such as "My Information" remain unowned.
  const EXTERNAL_FORM_SECTION_RE = /\b(?:personal\s+(?:details|information|data)|contact\s+(?:details|information)|dati\s+(?:personali|anagrafici)|informazioni\s+personali|donn[ée]es\s+personnelles|informations\s+personnelles|pers[öo]nliche\s+(?:daten|angaben|informationen))\b/i;
  const headingBeforeSoleForm = (form, element) => [...document.querySelectorAll('h1, h2, h3, h4, legend')]
    .filter((heading) => {
      if (!shown(heading) || inSiteChrome(heading)) return false;
      if (!(heading.compareDocumentPosition(form) & FOLLOWING)) return false;
      if (heading.closest('form') && heading.closest('form') !== form) return false;
      const section = heading.closest(SECTIONS);
      if (section && !section.contains(form)) return false;
      return EXTERNAL_FORM_SECTION_RE.test(clean(captionText(heading, element)));
    })
    .map((heading) => clean(captionText(heading, element))).at(-1) || '';
  // Address ownership is distinct from the flattened sibling-question text.
  // A work-history or birthplace ancestor must survive an inner field group;
  // a birth-date sibling must not become the owner of a residence control.
  const ownedAddressContext = (element) => {
    const result = { section: '', owners: [], unknown: false };
    const containingForm = element.closest('form');
    const actualForm = element.form || containingForm;
    if ((actualForm && containingForm && actualForm !== containingForm)
      || ('form' in element && element.hasAttribute('form') && !element.form)) {
      result.unknown = true;
      return result;
    }
    let boundary = actualForm || element.closest('[role="form"], dialog, [role="dialog"], main, [role="main"]') || document.body;
    if (actualForm) {
      const container = actualForm.closest('main, [role="main"], section');
      const forms = container ? [...container.querySelectorAll('form')] : [];
      // A containing semantic section with one actual form can own its
      // preceding heading. A document body or another form cannot.
      if (container?.contains(element) && forms.length === 1 && forms[0] === actualForm) boundary = container;
      else if (!containingForm) { result.unknown = true; return result; }
    }
    if (!boundary) return result;
    const scopes = `${QUESTION_GROUP_SELECTOR}, form, [role="form"], section, article, dialog, [role="dialog"], [role="tabpanel"], [role="region"], main, [role="main"], [aria-label], [aria-labelledby]`;
    const add = (value) => {
      if (String(value || '').replace(/\s+/g, ' ').trim().length > 300) { result.unknown = true; return false; }
      const name = clean(value);
      if (name && !result.owners.includes(name)) result.owners.push(name);
      if (result.owners.length > 16) { result.owners = []; result.unknown = true; return false; }
      return true;
    };
    const ownQuestion = clean(labelFor(element));
    const scopesToRead = [];
    for (let node = element.parentElement; node; node = node.parentElement) {
      // A control explicitly associated with this sole form keeps the
      // submitted form's own names as well as its visible containing scopes.
      if (node === boundary && actualForm && !containingForm) scopesToRead.push(actualForm);
      scopesToRead.push(node);
      if (node === boundary) break;
    }
    for (const node of scopesToRead) {
      if (node.matches(scopes)) {
        const names = [];
        const addName = value => {
          const raw = String(value || '').replace(/\s+/g, ' ').trim();
          if (raw.length > 300) { result.unknown = true; return false; }
          if (raw && !names.includes(raw)) {
            if (names.length >= 16) { result.unknown = true; return false; }
            names.push(raw);
          }
          return true;
        };
        const heading = [...node.children].filter(child => /^H[1-4]$/.test(child.tagName)
          && shown(child) && (node === actualForm && !containingForm || child.compareDocumentPosition(element) & FOLLOWING)).at(-1);
        if (heading && clean(captionText(heading, element)) !== ownQuestion
          && !addName(captionText(heading, element))) return result;
        if (!addName(node.getAttribute('aria-label') || '')) return result;
        for (const id of (node.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) {
          const matches = node.ownerDocument.querySelectorAll(`[id="${CSS.escape(id)}"]`);
          if (matches.length !== 1) { result.unknown = true; return result; }
          const named = matches[0];
          let name = captionText(named, element);
          // In SuccessFactors RCM the group explicitly references a heading
          // whose sole content is the section toggle. Its caption names this
          // group, unlike a button incidentally embedded in a field label.
          if (!name && isSuccessFactorsPage() && node.getAttribute('role') === 'group'
            && /^H[1-4]$/.test(named.tagName) && !node.contains(named)
            && node.parentElement?.contains(named)) {
            const toggles = named.querySelectorAll('button, [role="button"]');
            if (toggles.length === 1 && shown(toggles[0])) name = captionTextWithoutInteractiveControls(toggles[0]);
          }
          if (!name) { result.unknown = true; return result; }
          if (!addName(name)) return result;
        }
        const legend = [...node.children].find(child => child.tagName === 'LEGEND');
        if (legend && !addName(captionText(legend, element))) return result;
        if (!add(names.join(' · '))) return result;
      }
      if (node === boundary) break;
    }
    // SuccessFactors can render the profile/job sections as disclosure
    // buttons whose controlled panels have no semantic region or heading.
    // The exact aria-controls relationship is ownership proof; a nearby
    // button label alone is not. When a page also has an expand-all control,
    // keep the deepest controlled panel so its section owns the field.
    if (!result.unknown && !result.owners.length) {
      const candidates = [];
      for (const toggle of document.querySelectorAll('button[aria-controls], [role="button"][aria-controls]')) {
        if (!shown(toggle)) continue;
        const references = idRefs(toggle.getAttribute('aria-controls'));
        if (references.length !== 1) continue;
        const targets = [...document.querySelectorAll('[id]')].filter(node => node.id === references[0]);
        if (targets.length !== 1 || !targets[0].contains(element)) continue;
        const labelledBy = (toggle.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
          .map(textOf).filter(Boolean).join(' ');
        const label = clean(labelledBy || toggle.getAttribute('aria-label') || toggle.getAttribute('title')
          || toggle.innerText || toggle.textContent);
        if (label && label.length <= 300) candidates.push({ target: targets[0], label });
      }
      const specific = candidates.filter(candidate => !candidates.some(other =>
        other !== candidate && other.target !== candidate.target && candidate.target.contains(other.target)));
      if (specific.length === 1) add(specific[0].label);
    }
    const section = headingBefore(element);
    const externalSection = actualForm && boundary === actualForm
      ? headingBeforeSoleForm(actualForm, element) : '';
    const owned = [...boundary.querySelectorAll('h1, h2, h3, h4, legend')].some(heading => {
      const owner = heading.closest(scopes);
      const matches = owner?.contains(element) && shown(heading)
        && Boolean(heading.compareDocumentPosition(element) & FOLLOWING)
        && clean(captionText(heading, element)) === section;
      if (matches && String(heading.innerText || heading.textContent || '').replace(/\s+/g, ' ').trim().length > 300) result.unknown = true;
      return matches;
    });
    result.section = owned ? section : externalSection;
    return result;
  };
  // The words of a bounded question/upload zone, or a short, immediate
  // sibling question. Page-level copy is not evidence for a generated-id label.
  const normalizeInstructionText = (value) => clean(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const GLOBAL_FORM_ACTION_RE = /^(?:(?:(?:please|bitte|veuillez|merci de|si prega di|per favore|per cortesia)\s+)?(?:complete|finish|review|check|read|fill(?:\s+in)?|submit|apply|continue|ensure|make\s+sure|complet\w*|compil\w*|termin\w*|finisc\w*|rived\w*|controll\w*|legg\w*|invi\w*|candidat\w*|prosegu\w*|assicur\w*|rempl\w*|verifi\w*|soumett\w*|postul\w*|poursuiv\w*|assur\w*|vollstand\w*|vervollstand\w*|full\w*|pruf\w*|les\w*|reich\w*|bewerb\w*|stell\s+sicher)\b|bitte\s+(?:das|die|den|der|ein|eine|einen|dieses|diese|diesen)?\s*formular\w*(?:\s+vollstand\w*)?\s+ausfull\w*\b)[^.!?…]*(?:[.!?…]+)?$/;
  const GLOBAL_FORM_SCOPE_RE = /\b(?:all|every|remaining|following)\b.{0,45}\b(?:sections?|steps?|fields?|questions?)\b|\b(?:tutti|tutte|ogni|restanti|seguenti|rimanenti)\b.{0,45}\b(?:sezion\w*|passagg\w*|camp\w*|domand\w*|informazion\w*)\b|\b(?:alle|jeden|verbleibenden|folgenden|samtlich\w*)\b.{0,45}\b(?:abschnitt\w*|schritt\w*|feld\w*|frag\w*|angab\w*|information\w*)\b|\b(?:tous|toutes|chaque|restants|restantes|suivants|suivantes)\b.{0,45}\b(?:sections?|etapes?|champs?|questions?|informations?)\b/;
  const GLOBAL_FORM_BEFORE_SUBMIT_RE = /\b(?:before|prior to)\b.{0,60}\b(?:applying|submitting|you submit)\b|\b(?:prima di|prima dell[aeiou]|prima dell['’])\b.{0,60}\b(?:candidat\w*|invi\w*|present\w*)\b|\b(?:avant de|avant d)\b.{0,60}\b(?:postul\w*|soumett\w*|envoy\w*|valid\w*)\b|\b(?:bevor|vor dem)\b.{0,60}\b(?:bewerb\w*|absend\w*|einreich\w*|senden)\b/;
  const GENERIC_FORM_SCOPE_RE = /\b(?:this|the|a|your)\s+form\b|\b(?:il|lo|la|un|una|questo|questa)\s+modulo\b|\b(?:das|dieses|ein|dein|ihr)\s+formular\b|\b(?:ce|cette|le|la|un|une|votre)\s+formulaire\b/;
  const PRIVACY_ACK_QUESTION_HINT_RE = /^(?:(?:please|bitte|veuillez)\s+)?(?:select|check|tick|mark|seleziona(?:re)?|spunta|contrassegna|aktivieren|markieren|kreuzen|wahlen|cochez|cocher|selectionnez|selectionner|coche|selectionne)\b.{0,220}\b(?:privacy|datenschutz\w*|informativa|confidentialite)\b/;
  const isGlobalFormInstruction = (value) => {
    const text = normalizeInstructionText(value);
    return GLOBAL_FORM_ACTION_RE.test(text)
      && (GLOBAL_FORM_SCOPE_RE.test(text) || GLOBAL_FORM_BEFORE_SUBMIT_RE.test(text) || GENERIC_FORM_SCOPE_RE.test(text));
  };
  const isQuestionLabelText = (value) => {
    const text = normalizeInstructionText(value);
    const punctuationIsPartOfPrivacyQuestion = PRIVACY_ACK_QUESTION_HINT_RE.test(text);
    return value.length <= 120
      && (!/[.!…]\s*$/.test(value) || punctuationIsPartOfPrivacyQuestion)
      && !isGlobalFormInstruction(value);
  };
  const zoneText = (element) => {
    const parent = element.parentElement;
    if (!parent) return '';
    const file = element.type === 'file';
    const dropZone = file && element.closest('[class*="dropzone"], [class*="drop-zone"], [class*="file-upload"], [data-dropzone], [data-file-dropzone]');
    const group = element.closest(QUESTION_GROUP_SELECTOR);
    const singleQuestionGroup = group && oneQuestionGroup(group, element) ? group : null;
    const containers = [];
    if (dropZone) containers.push(dropZone);
    for (let node = parent, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
      if (node.matches('body, main, [role="main"]')) {
        if (node === dropZone && !containers.includes(node)) containers.push(node);
        break;
      }
      if (node !== parent && node.matches('section, article, dialog, [role="dialog"], [role="region"], [role="tabpanel"]')) break;
      if (!containers.includes(node)) containers.push(node);
      if (node === dropZone || node === group || node.matches('form, [role="form"]')) break;
    }
    const childUnder = (container) => {
      let child = element;
      while (child.parentElement && child.parentElement !== container) child = child.parentElement;
      return child.parentElement === container ? child : null;
    };
    for (const node of containers) {
      const bounded = node === dropZone || node === singleQuestionGroup;
      const walker = document.createTreeWalker(node, 4);
      const controls = [...node.querySelectorAll(QUESTION_CONTROL_SELECTOR)];
      const branch = childUnder(node);
      const isQuestionSibling = (sibling) => sibling?.matches('span, [class*="label"], [class*="question"], [role="heading"]')
        && !sibling.matches(QUESTION_CONTROL_SELECTOR) && !sibling.querySelector(QUESTION_CONTROL_SELECTOR);
      const siblingRun = (start, direction) => {
        const siblings = [];
        for (let sibling = start; isQuestionSibling(sibling); sibling = direction === 'before'
          ? sibling.previousElementSibling : sibling.nextElementSibling) siblings.push(sibling);
        return direction === 'before' ? siblings.reverse() : siblings;
      };
      const joinSiblingParts = (parts) => parts.reduce((joined, part) => {
        if (!joined || !part) return joined + part;
        const needsSpace = !/\s$/.test(joined) && !/^\s/.test(part)
          && !/['’`-]$/.test(joined) && !/^[,.;!?):\]}]/.test(part);
        return `${joined}${needsSpace ? ' ' : ''}${part}`;
      }, '');
      const questionRuns = [
        siblingRun(branch?.previousElementSibling, 'before'),
        siblingRun(branch?.nextElementSibling, 'after'),
      ].filter((siblings) => siblings.length > 0);
      const questionSiblings = questionRuns.flat();
      let siblingBefore = '';
      let siblingAfter = '';
      let contextBefore = '';
      let contextAfter = '';
      for (const siblings of questionRuns) {
        const parts = [];
        for (const sibling of siblings) {
          const siblingWalker = document.createTreeWalker(sibling, 4);
          const siblingParts = [];
          for (let siblingText = siblingWalker.nextNode(); siblingText; siblingText = siblingWalker.nextNode()) {
            if (file && siblingText.parentElement?.closest('svg')) continue;
            if (siblingText.parentElement?.closest(`${QUESTION_CONTROL_SELECTOR}, select, option, textarea, [role="listbox"], [role="option"], h1, h2, h3, h4, legend`)) continue;
            siblingParts.push(siblingText.textContent || '');
          }
          parts.push(siblingParts.join(''));
        }
        const value = clean(joinSiblingParts(parts));
        if (!value || !isQuestionLabelText(value)) continue;
        const boundary = siblings[0];
        // eslint-disable-next-line no-bitwise
        const isBefore = Boolean(boundary.compareDocumentPosition(element) & FOLLOWING);
        const crossesControl = controls.some((control) => control !== element && (isBefore
          ? (boundary.compareDocumentPosition(control) & FOLLOWING) && (control.compareDocumentPosition(element) & FOLLOWING)
          : (element.compareDocumentPosition(control) & FOLLOWING) && (control.compareDocumentPosition(boundary) & FOLLOWING)));
        const belongsAfterAnotherControl = !isBefore && controls.some((control) => control !== element
          && (siblings[siblings.length - 1].compareDocumentPosition(control) & FOLLOWING));
        if (crossesControl || belongsAfterAnotherControl) continue;
        if (isBefore && !siblingBefore) siblingBefore = value;
        else if (!isBefore && !siblingAfter) siblingAfter = value;
      }
      const fileZoneParent = file && node === parent && questionSiblings.length > 0
        && !parent.matches('form, [role="form"]');
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        // Never from inside a control: a select's first option is an answer, not a question.
        const owner = text.parentElement;
        if (file && owner?.closest('svg')) continue;
        if (owner?.closest(`${QUESTION_CONTROL_SELECTOR}, select, option, textarea, [role="listbox"], [role="option"], h1, h2, h3, h4, legend`)) continue;
        if (questionSiblings.some((sibling) => sibling.contains(owner))) continue;
        const value = clean(text.textContent);
        if (!value) continue;
        if (isGlobalFormInstruction(value)) continue;
        if (bounded && node !== dropZone && !isQuestionLabelText(value)) continue;
        if (!bounded && !(node === parent && fileZoneParent)) continue;
        // eslint-disable-next-line no-bitwise
        const isBefore = Boolean(text.compareDocumentPosition(element) & FOLLOWING);
        const crossesControl = controls.some((control) => control !== element && (isBefore
          ? (text.compareDocumentPosition(control) & FOLLOWING) && (control.compareDocumentPosition(element) & FOLLOWING)
          : (element.compareDocumentPosition(control) & FOLLOWING) && (control.compareDocumentPosition(text) & FOLLOWING)));
        if (crossesControl) continue;
        if (isBefore) contextBefore = value;
        else if (!isBefore && !contextAfter) contextAfter = value;
      }
      const words = node === dropZone
        ? contextBefore || siblingBefore || contextAfter || siblingAfter
        : siblingBefore || contextBefore || siblingAfter || contextAfter;
      if (words) return words.slice(0, 240);
    }
    return '';
  };
  const groupQuestion = (element) => {
    const group = element.closest(QUESTION_GROUP_SELECTOR);
    for (const legend of ownedGroupLabels(group, QUESTION_LABEL_SELECTOR, element)) {
      if (legend.closest('label')?.hasAttribute('for') || legend.querySelector('label[for]')) continue; // An option's label never names the whole group.
      const text = !legend.contains(element) && clean(legend.innerText || legend.textContent);
      if (text) return text;
    }
    return '';
  };
  // Ids stay unique per document: a component that clones a node (Personio
  // resets its file input that way) copies data-aa-id too, so every copy after
  // the first one gets a new id.
  const seen = new Set();
  for (const element of document.querySelectorAll('[data-aa-id]')) {
    const id = element.getAttribute('data-aa-id');
    if (seen.has(id)) element.removeAttribute('data-aa-id');
    else seen.add(id);
  }
  let counter = Number(document.documentElement.getAttribute('data-aa-counter') || 0);
  const idFor = (element) => {
    if (!element.getAttribute('data-aa-id')) {
      counter += 1;
      element.setAttribute('data-aa-id', `f${counter}`);
    }
    return element.getAttribute('data-aa-id');
  };
  // A field and an action in separate forms can still belong to one explicit
  // application section. Keep the DOM owner identity as well as its caption;
  // identical page headings alone do not prove that relationship.
  const SECTION_GROUP_SELECTOR = 'fieldset, section, article, [role="group"], [role="region"], [role="tabpanel"], [role="form"]';
  const sectionGroupFor = (element) => {
    for (let group = element.parentElement; group; group = group.parentElement) {
      if (!group.matches(SECTION_GROUP_SELECTOR)) continue;
      const ariaLabel = clean(group.getAttribute('aria-label') || '');
      const labelledBy = (group.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
      const labelledByIsUnique = labelledBy.every(id => [...document.querySelectorAll('[id]')].filter(node => node.id === id).length === 1);
      const accessibleLabel = labelledBy.length && labelledByIsUnique
        ? clean(labelledBy.map(textOf).filter(Boolean).join(' · ')) : '';
      const heading = [...group.querySelectorAll('h1, h2, h3, h4, legend')]
        .filter(candidate => candidate.closest(SECTION_GROUP_SELECTOR) === group
          && shown(candidate)
          // eslint-disable-next-line no-bitwise
          && (candidate.compareDocumentPosition(element) & FOLLOWING))
        .at(-1);
      const label = ariaLabel || accessibleLabel || (heading ? clean(captionText(heading, element)) : '');
      if (label) return { sectionGroupId: idFor(group), sectionGroup: label.slice(0, 240) };
    }
    return {};
  };
  const applicationScopeFor = (element) => {
    const scope = element.closest('main, [role="main"], [role="application"]');
    return scope ? { applicationScopeId: idFor(scope) } : {};
  };
  const applicationOwnershipFor = (element) => {
    const roleForm = element.closest('[role="form"], [data-automation-id="applyFlowPage"]');
    return {
      ...applicationScopeFor(element),
      ...sectionGroupFor(element),
      ...(roleForm ? { roleFormId: idFor(roleForm) } : {}),
    };
  };
  // Pinpoint's New Application form has no semantic section around its
  // applicant address. The exact route, tenant host, applicant identity and a
  // tight address cluster together prove that these controls belong to the
  // candidate; the raw Rails country name is part of that same contract.
  const PINPOINT_HOST_RE = /^[a-z0-9-]+\.pinpointhq\.com$/i;
  const PINPOINT_APPLICATION_ROUTE_RE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?postings\/([^/]+)\/applications(?:\/new)?\/?$/iu;
  const PINPOINT_COUNTRY_NAME_RE = /^application_form\[application\]\[country\]$/i;
  // Pinpoint renders these service controls inside the applicant form. They
  // remain useful as chrome evidence, but never as an application entry or a
  // required question. Keep the vocabulary exact so a real candidate action
  // such as "Submit application" cannot be classified by a partial match.
  const PINPOINT_FORM_CHROME_RE = /^(?:save(?:\s+(?:the\s+)?application)?\s+for\s+later|save\s+for\s+later|cookies?|remove|cancel|close|discard(?:\s+(?:the\s+)?(?:draft|application))?|delete\s+draft|später\s+speichern|bewerbung\s+später\s+speichern|abbrechen|schließen|salva(?:\s+(?:la\s+)?candidatura)?\s+per\s+dopo|annulla|chiudi|enregistrer\s+(?:la\s+)?candidature\s+pour\s+plus\s+tard|annuler|fermer)[.!:;]?$/iu;
  const pinpointNativeSelectName = (field) => {
    const nativeSelectId = String(field?.nativeSelectId || '').trim();
    if (!nativeSelectId) return '';
    const native = [...document.querySelectorAll('[id]')].filter(element => element.id === nativeSelectId);
    return native.length === 1 && native[0].tagName === 'SELECT'
      ? clean(native[0].getAttribute('name') || '')
      : '';
  };
  const pinpointCaption = (field) => clean(field?.label || '')
    .replace(/^\s*\((?:required|mandatory|obbligatorio|erforderlich|pflichtfeld|obligatoire)\)\s*/i, '')
    .replace(/\s*\((?:required|mandatory|obbligatorio|erforderlich|pflichtfeld|obligatoire)\)\s*$/i, '')
    .replace(/[＊*]/g, '').replace(/[:?]\s*$/, '').trim();
  const pinpointApplicantAddressRole = (field) => {
    const name = pinpointNativeSelectName(field) || clean(field?.name || '');
    if (PINPOINT_COUNTRY_NAME_RE.test(name)) return 'country';
    const caption = pinpointCaption(field);
    if (/^address\s+line\s+1$/i.test(caption)) return 'street';
    if (/^address\s+line\s+2$/i.test(caption)) return 'streetOptional';
    if (/^(?:town|city)$/i.test(caption)) return 'city';
    if (/^(?:postcode|postal\s+code|zip\s+code)$/i.test(caption)) return 'postalCode';
    return '';
  };
  const pinpointIdentityField = (field, kind) => {
    const caption = pinpointCaption(field);
    if (kind === 'email') return field?.inputType === 'email' || /^(?:email|email\s+address|e-mail)$/i.test(caption) || clean(field?.autocomplete || '') === 'email';
    if (kind === 'given') return /^(?:first\s+name|first_name|firstname|forename)$/i.test(caption);
    return /^(?:last\s+name|last_name|lastname|surname)$/i.test(caption);
  };
  const applyPinpointApplicantAddressOwnership = () => {
    const route = PINPOINT_APPLICATION_ROUTE_RE.exec(String(location?.pathname || ''));
    if (!PINPOINT_HOST_RE.test(String(location?.hostname || '')) || !route) return null;
    const fieldsByForm = new Map();
    for (const field of fields) {
      if (!Number.isSafeInteger(field?.form) || field.form < 0) continue;
      const group = fieldsByForm.get(field.form) || [];
      group.push(field);
      fieldsByForm.set(field.form, group);
    }
    const applicantForms = [];
    for (const group of fieldsByForm.values()) {
      if (!group.some(field => pinpointIdentityField(field, 'email'))
        || !group.some(field => pinpointIdentityField(field, 'given'))
        || !group.some(field => pinpointIdentityField(field, 'family'))) continue;
      const addressFields = group.map((field, index) => ({ field, index, role: pinpointApplicantAddressRole(field) }));
      const qualifyingClusters = [];
      for (const street of addressFields.filter(item => item.role === 'street')) {
        for (const city of addressFields.filter(item => item.role === 'city')) {
          for (const postalCode of addressFields.filter(item => item.role === 'postalCode')) {
            for (const country of addressFields.filter(item => item.role === 'country')) {
              const start = Math.min(street.index, city.index, postalCode.index, country.index);
              const end = Math.max(street.index, city.index, postalCode.index, country.index);
              const span = end - start;
              if (span > 6) continue;
              qualifyingClusters.push({ start, end });
            }
          }
        }
      }
      if (qualifyingClusters.length === 1) applicantForms.push({ group, ...qualifyingClusters[0] });
    }
    if (applicantForms.length !== 1) return null;
    const { group, start, end } = applicantForms[0];
    const applicantOwner = { section: 'Personal information', owners: ['Personal information'], unknown: false };
    for (const [index, field] of group.entries()) {
      if (index < start || index > end) continue;
      const role = pinpointApplicantAddressRole(field);
      if (!['street', 'streetOptional', 'city', 'postalCode', 'country'].includes(role)) continue;
      const current = field.addressContext || {};
      if (current.unknown === true || String(current.section || '').trim() || (Array.isArray(current.owners) && current.owners.length)) continue;
      field.addressContext = applicantOwner;
    }
    return {
      form: group[0]?.form,
      postingId: route[1] || '',
      fieldIds: group.map(field => field.id).filter(Boolean),
      addressFieldIds: group
        .slice(start, end + 1)
        .filter(field => ['street', 'streetOptional', 'city', 'postalCode', 'country'].includes(pinpointApplicantAddressRole(field)))
        .map(field => field.id)
        .filter(Boolean),
    };
  };
  // A portal may replace a control while copying its data-aa-id. Keep a
  // page-local identity for the actual DOM node so a later snapshot cannot
  // mistake a fresh control for the one observed before the redraw.
  const controlIdentityState = window.__frontalierePortalControlIdentity || (() => {
    const state = { nodes: new WeakMap(), next: 0 };
    Object.defineProperty(window, '__frontalierePortalControlIdentity', { configurable: true, value: state });
    return state;
  })();
  // A same-URL iframe navigation creates a new document but may reuse the
  // browsing context (and therefore reset the per-document control counter).
  // Keep an identity on the Document itself so a fresh control can never
  // inherit the identity of the previous document.
  const documentInstance = (() => {
    const key = '__frontalierePortalDocumentInstance';
    const existing = document[key];
    if (typeof existing === 'string' && existing) return existing;
    const random = typeof window.crypto?.randomUUID === 'function'
      ? window.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const identity = `document-${random}`;
    Object.defineProperty(document, key, { configurable: false, enumerable: false, value: identity });
    return identity;
  })();
  const controlInstanceFor = (element) => {
    let instance = controlIdentityState.nodes.get(element);
    if (!instance) {
      controlIdentityState.next += 1;
      instance = `control-${controlIdentityState.next}`;
      controlIdentityState.nodes.set(element, instance);
    }
    return instance;
  };
  // A limit the form states only in words or with a counter ("max. 500
  // caratteri", "0 / 1000"): shortened by us at a sentence end rather than cut
  // by the portal mid-sentence (career-ops counts the final answer).
  const statedLimit = (element) => {
    const described = (element.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent || '').join(' ');
    const zone = `${described} ${element.parentElement?.parentElement?.textContent || ''}`.slice(0, 2000);
    const words = /(?:max(?:imum|imal)?\.?|massimo|höchstens|jusqu'à|bis zu|up to|fino a)\s*(\d{2,5})\s*(?:characters|chars|caratteri|zeichen|caractères)/i.exec(zone);
    // A counter only from the field's own description: "Step 1 / 12" is no limit.
    const counter = /\b\d{1,5}\s*\/\s*(\d{2,5})\b/.exec(described);
    return Number(words?.[1] || counter?.[1]) || null;
  };
  const fields = [];
  // JOIN's date picker is a question made of two comboboxes and a grid of day
  // buttons. Treat the widget as one field: exposing its implementation
  // controls separately gives the planner two generated questions and leaves
  // the disabled next button untouched.
  const datePickerSelector = '[data-scope="date-picker"][data-part="root"]';
  for (const picker of document.querySelectorAll(datePickerSelector)) {
    if (!readable(picker)) continue;
    const label = clean(labelFor(picker));
    const selected = picker.querySelector('[data-part="table-cell-trigger"][data-selected], [data-part="table-cell-trigger"][aria-selected="true"]')?.getAttribute('data-value') || '';
    fields.push({
      id: idFor(picker),
      kind: 'date',
      ...dialogMeta(picker),
      inputType: 'date',
      name: clean(picker.getAttribute('name') || ''),
      label,
      context: sectionContext(picker),
      addressContext: ownedAddressContext(picker),
      required: ariaRequiredToken(picker) !== 'false' && !picker.hasAttribute('data-optional'),
      value: clean(selected),
      search: false,
      maxLength: null,
      accept: '',
      autocomplete: clean(picker.getAttribute('autocomplete') || ''),
      invalid: picker.getAttribute('aria-invalid') === 'true',
      ...(isSiteChromeControl(picker) ? { chrome: true } : {}),
    });
  }
  for (const wrapper of document.querySelectorAll('[data-automation-id="dateInputWrapper"]')) {
    if (!readable(wrapper) || wrapper.closest(datePickerSelector)) continue;
    const spins = [...wrapper.querySelectorAll('[role="spinbutton"]')];
    if (!spins.length) continue;
    const formField = wrapper.closest('[data-automation-id*="formField"]')
      || wrapper.querySelector('[data-automation-id*="formField"]');
    const formLabel = clean(formField?.querySelector('label, [data-automation-id*="Label"]')?.textContent || '');
    const rawLabel = formLabel || clean(labelFor(wrapper));
    const rawId = `${wrapper.id || ''} ${formField?.getAttribute('data-automation-id') || ''}`;
    const label = /--startDate\b|startDate/i.test(rawLabel) || (!rawLabel && /startDate/i.test(rawId))
      ? 'From*'
      : /--endDate\b|endDate/i.test(rawLabel) || (!rawLabel && /endDate/i.test(rawId))
        ? 'To*'
        : rawLabel;
    const readSpin = (spin) => {
      return [
        'value' in spin ? spin.value : '',
        spin.getAttribute('aria-valuenow'),
        spin.textContent,
      ].map(clean).find((value) => /^\d+$/.test(value)) || '';
    };
    const spinTag = (s) => `${s.getAttribute('data-automation-id') || ''} ${s.getAttribute('aria-label') || ''}`;
    const matchedMonth = spins.find((s) => /month|monat|mois|mese|\bmes\b/i.test(spinTag(s)));
    const matchedYear = spins.find((s) => /year|jahr|ann|a[ñn]o/i.test(spinTag(s)));
    const matchedDay = spins.find((s) => /day|tag|jour|giorn|d[ií]a/i.test(spinTag(s)));
    const hasDay = Boolean(matchedDay || spins.length >= 3);
    const monthSpin = matchedMonth || (hasDay ? spins[1] : spins[0]);
    const yearSpin = matchedYear || (hasDay ? spins[2] : spins[1]);
    const daySpin = matchedDay || (hasDay ? spins.find((s) => s !== monthSpin && s !== yearSpin) || spins[0] : null);
    const dd = daySpin ? readSpin(daySpin) : '';
    const mm = monthSpin ? readSpin(monthSpin) : '';
    const yyyy = yearSpin ? readSpin(yearSpin) : '';
    const required = ariaRequiredToken(wrapper) !== 'false'
      || Boolean(formField?.querySelector('[aria-required="true"], abbr[title*="required" i]'))
      || /[＊*]/.test(label);
    fields.push({
      id: idFor(wrapper),
      kind: 'text',
      widget: hasDay ? 'workday-full-date' : 'workday-date',
      ...dialogMeta(wrapper),
      inputType: 'date',
      name: clean(wrapper.getAttribute('name') || ''),
      ...semanticIdentifiers(wrapper),
      dataAutomationId: clean(formField?.getAttribute('data-automation-id') || wrapper.getAttribute('data-automation-id') || ''),
      label,
      context: sectionContext(wrapper),
      addressContext: ownedAddressContext(wrapper),
      section: headingBefore(wrapper),
      required,
      value: hasDay
        ? (dd && mm && yyyy ? `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}` : '')
        : (mm && yyyy ? `${mm.padStart(2, '0')}/${yyyy}` : ''),
      search: false,
      maxLength: null,
      accept: '',
      autocomplete: '',
      invalid: wrapper.getAttribute('aria-invalid') === 'true' || spins.some((s) => s.getAttribute('aria-invalid') === 'true'),
      ...(isSiteChromeControl(wrapper) ? { chrome: true } : {}),
    });
  }
  // Which <form> a control is sent with (-1: none). A password in the form
  // that also asks for the CV is the application's own (account.mjs).
  const forms = [...document.forms];
  const formOf = (element) => {
    const form = element?.form || element?.closest?.('form');
    return form ? forms.indexOf(form) : -1;
  };
  const radios = new Map();
  const HONEYPOT_LABEL = /\b(?:for|nur für|solo per|pour les) (?:robots?|bots?|roboter)\b|\bif you(?:'|’)?re (?:a )?human\b|\bif you are (?:a )?human\b/i;
  const CV_SECTION_TITLE_RE = /^(?:cv|r[eé]sum[eé]\s*\/\s*cv|lebenslauf|curriculum(?:\s+vitae)?)(?:\b|$)/iu;
  const FILE_UPLOAD_MACHINE_LABEL_RE = /^file[-_ ]upload[-_ ]input(?:[-_ ]ref)?$/i;
  // Some SuccessFactors tenants render one registration password control as
  // `type=text` while keeping the password label and the show-password
  // affordance. Preserve the semantic type so account detection and the
  // planner never treat that control as a candidate answer.
  const PASSWORD_REPEAT_HINT = String.raw`(?:again|confirmation|confirm|repeat|retype|verify|wiederholen|bestätigen|bestatigen|erneut(?:\s+eingeben)?|di\s+nuovo|conferma|confermare|verifica|vérifier|répéter|confirmer)`;
  const PASSWORD_FIELD_LABEL_RE = new RegExp(
    String.raw`^(?:[\p{L}\d][\p{L}\d'’.-]*\s+)*(?:password|passwort|kennwort|mot\s+de\s+passe|contraseña|senha|parola\s+(?:d['’]ordine|chiave))(?:\s+${PASSWORD_REPEAT_HINT})?(?:\s*[*:!?]|\s*\((?:required|mandatory|erforderlich|obbligatorio|obligatoire|obligatorisch)\))*\s*$`,
    'iu',
  );
  const PASSWORD_IDENTIFIER_RE = new RegExp(
    String.raw`(?:^|[^\p{L}\d])(?:password|passwort|kennwort|mot\s+de\s+passe|contraseña|senha|parola\s+(?:d['’]ordine|chiave))(?:(?:[^\p{L}\d]${PASSWORD_REPEAT_HINT})?[^\p{L}\d]*)$`,
    'iu',
  );
  const normalizeIdentifier = (value) => clean(value)
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([\p{L}])([\d])/gu, '$1 $2')
    .replace(/([\d])([\p{L}])/gu, '$1 $2');
  const isPasswordIdentifier = (value) => PASSWORD_IDENTIFIER_RE.test(normalizeIdentifier(value));
  const controls = document.querySelectorAll('input, select, textarea, [role="combobox"]');
  for (const element of controls) {
    const tag = element.tagName.toLowerCase();
    const type = tag === 'input' ? (element.getAttribute('type') || 'text').toLowerCase() : tag;
    if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
    // Only omit a search control identified as site-global. An application
    // can place required fields inside the employer's header or footer.
    if (isSiteGlobalSearchField(element)) continue;
    if (isSiteLanguageControl(element)) continue;
    if (element.closest(datePickerSelector) || element.closest('[data-automation-id="dateInputWrapper"]')) continue;
    if (element.disabled || element.readOnly || !readable(element)) continue;
    // A field its own label keeps for robots («This input is for robots only, do not enter if you're human»)
    // is a trap whatever its size: never a field of the form.
    if (element.getAttribute('data-automation-id') === 'beecatcher' || HONEYPOT_LABEL.test(labelFor(element))) continue;
    const required = element.required || hasAriaRequired(element) || element.hasAttribute('data-required');
    if (type === 'radio') {
      const name = element.name || element.id;
      const question = groupQuestion(element);
      const entry = radios.get(name) || { id: idFor(element), kind: 'radio', ...dialogMeta(element), name, label: question || labelFor(element), ...privacyFieldMetadata(element, question || labelFor(element)), context: sectionContext(element), addressContext: ownedAddressContext(element), section: headingBefore(element), required, value: '', options: [] };
      // Required natively on any option, or by the group's own label ("Geschlecht* (erforderlich)").
      entry.required = entry.required || required || Boolean(question && REQUIRED_LABEL.test(question))
        || hasRequiredMarker(element, question || labelFor(element));
      entry.options.push({ value: element.value, label: labelFor(element), aaId: idFor(element) });
      // The chosen option, so a page planned again does not choose it again.
      if (element.checked) entry.value = labelFor(element);
      radios.set(name, entry);
      continue;
    }
    // Workday's "selectinput" is a search box whose chosen value is a pill next to it.
    const multiselectId = element.getAttribute('data-uxi-multiselect-id');
    const pills = multiselectId
      ? [...document.querySelectorAll(`[data-uxi-widget-type="selectinputlistitem"][data-uxi-multiselect-id="${CSS.escape(multiselectId)}"]`)].map((item) => clean(item.innerText)).filter(Boolean)
      : [];
    const section = headingBefore(element);
    const nativeLabel = type === 'checkbox' ? checkboxLabelFor(element) : labelFor(element);
    const label = type === 'file' && CV_SECTION_TITLE_RE.test(section)
      && (!nativeLabel || FILE_UPLOAD_MACHINE_LABEL_RE.test(nativeLabel))
      ? section : nativeLabel;
    const autocomplete = clean(element.getAttribute('autocomplete') || '');
    const passwordAutocomplete = autocomplete.split(/\s+/).some(token => /^(?:current|new)-password$/i.test(token));
    const passwordIdentifier = [element.getAttribute('name') || '', element.id || ''].some(isPasswordIdentifier);
    const fieldInputType = type === 'text'
      && (PASSWORD_FIELD_LABEL_RE.test(label) || passwordIdentifier || passwordAutocomplete)
      ? 'password' : type;
    // The visible Umantis date input has no submitted name. Its owned
    // day/month/year controls are the values the server actually receives.
    const picker = element.matches('input[data-picker-enabled="true"][data-picker-type="date"]')
      ? element.closest('fieldset.date.singular-input[data-picker-enabled="true"]') : null;
    const dateGroup = picker && element.getAttribute('data-group-id');
    const dateTrigger = picker && element.getAttribute('data-picker-trigger');
    const dateParts = dateGroup && /^[\w-]+$/.test(dateGroup) && ['year', 'month', 'day'].map(part =>
      picker.querySelector(`input[type="hidden"][id="${dateGroup}_${part}"][name]`));
    const umantisDate = Array.isArray(dateParts) && dateParts.every(part => part && part.form === element.form)
      && dateParts.every(part => part.name === dateParts[0].name)
      && /^#[\w-]+$/.test(dateTrigger || '') && picker.querySelector(`button[type="button"]${dateTrigger}`);
    const submittedDate = umantisDate && dateParts.every((part, index) =>
      (index === 0 ? /^\d{4}$/ : /^\d{1,2}$/).test(part.value))
      ? dateParts.map((part, index) => part.value.padStart(index === 0 ? 4 : 2, '0')).join('-') : '';
    const dateMs = Date.parse(submittedDate + 'T00:00:00Z');
    const committedDate = submittedDate && Number.isFinite(dateMs)
      && new Date(dateMs).toISOString().slice(0, 10) === submittedDate ? submittedDate : '';
    const docuwareDropdown = tag === 'input' && type === 'text'
      && element.classList.contains('autocomplete')
      && Boolean(element.closest('.formControl')?.querySelector('button.ac-button'));
    const field = {
      id: idFor(element),
      kind: type === 'checkbox' ? 'checkbox' : type === 'file' ? 'file' : tag === 'select' ? 'select' : tag === 'textarea' ? 'textarea' : (element.getAttribute('role') === 'combobox' || docuwareDropdown) ? 'combobox' : 'text',
      ...dialogMeta(element),
      inputType: umantisDate ? 'date' : fieldInputType,
      ...(umantisDate ? { widget: 'umantis-date', dateTrigger } : {}),
      ...(docuwareDropdown ? { widget: 'docuware-autocomplete', selectLike: true } : {}),
      form: formOf(element),
      formId: element.form || element.closest('form') ? idFor(element.form || element.closest('form')) : '',
      domId: element.id || '',
      ...(type === 'file' ? { documentInstance, controlInstance: controlInstanceFor(element) } : {}),
      ...semanticIdentifiers(element),
      name: clean(element.getAttribute('name') || ''),
      label,
      ...(hasEmptyNativeLabelWithOwnedLegend(element, label) ? { emptyNativeLabelOwnedLegend: true } : {}),
      ...privacyFieldMetadata(element, label),
      context: sectionContext(element),
      addressContext: ownedAddressContext(element),
      section,
      required: required || REQUIRED_LABEL.test(label) || hasRequiredMarker(element, label)
        || Boolean(umantisDate && picker.closest('.form_content_row')?.querySelector(
          ':scope > .form_content_left_boundary > .form_content_left > .form_content_label_mustsign')),
      value: umantisDate ? committedDate : fieldInputType === 'password' || type === 'file'
        ? '' : pills.length ? pills.join(', ') : clean(element.value || ''),
      search: element.getAttribute('data-uxi-widget-type') === 'selectinput' || element.getAttribute('enterkeyhint') === 'search',
      ...(tag === 'input' && clean(element.getAttribute('inputmode') || element.inputMode || '')
        ? { inputMode: clean(element.getAttribute('inputmode') || element.inputMode || '') } : {}),
      ...(tag === 'input' && clean(element.getAttribute('pattern') || '')
        ? { pattern: clean(element.getAttribute('pattern') || '') } : {}),
      maxLength: Number(element.getAttribute('maxlength')) > 0 ? Number(element.getAttribute('maxlength')) : (tag === 'textarea' || type === 'text' ? statedLimit(element) : null),
      accept: type === 'file' ? clean(element.getAttribute('accept') || '') : '',
      autocomplete,
      invalid: element.getAttribute('aria-invalid') === 'true',
      ...(isSiteChromeControl(element) ? { chrome: true } : {}),
    };
    if (tag === 'select') {
      field.options = [...element.options].filter(option => !option.matches(':disabled') && !option.closest('optgroup:disabled')).map(option => nativeOption(option, element));
    }
    if (field.kind === 'combobox' && field.widget !== 'docuware-autocomplete') {
      // jQuery UI selectmenu renders a visible span around a hidden native
      // select. Its exact native/menu ownership exposes the full catalogue.
      const nativeId = element.classList.contains('ui-selectmenu-button') && element.id.endsWith('-button')
        ? element.id.slice(0, -7) : '';
      const native = nativeId && document.getElementById(nativeId);
      if (native?.tagName === 'SELECT' && !native.multiple
        && element.getAttribute('aria-owns') === `${nativeId}-menu`) {
        field.widget = 'jquery-selectmenu';
        field.nativeSelectId = nativeId;
        field.ownedList = `${nativeId}-menu`;
        field.options = [...native.options].filter(option => !option.matches(':disabled') && !option.closest('optgroup:disabled')).map(option => nativeOption(option, native));
        field.label = labelFor(native) || field.label;
        field.required ||= native.required || hasAriaRequired(native) || REQUIRED_LABEL.test(field.label);
        field.value = native.value ? clean(native.selectedOptions[0]?.textContent) : '';
        fields.push(field);
        continue;
      }
      // SuccessFactors' picklists (Coop, 2026-10-03): an input that shows
      // «Bitte auswählen» and loads its options into the list it owns once
      // opened. A select by another name: its options are read (extractFields).
      const owned = ownedListFor(element);
      field.ownedList = owned.ambiguous ? '' : owned.id;
      if (owned.ambiguous) field.ownedListAmbiguous = true;
      field.selectLike = Boolean(field.ownedList)
        // SuccessFactors localises its empty value too: Rolex's French form
        // says «Aucune sélection», not «Sélectionnez». It is still the same
        // owned picklist, not a free-text combobox.
        && (EMPTY_PICKLIST_RE.test(element.getAttribute('placeholder') || '')
          || EMPTY_PICKLIST_RE.test(element.value || '')
          || (isSuccessFactorsPage(channelType) && /paginatedselect/i.test(String(element.className || '')))
          // Some SuccessFactors tenants omit the prompt/class decoration on
          // required lazy picklists. The ARIA-owned listbox is the stable
          // control contract; without this branch the initial form snapshot
          // has no options and the planner cannot select the required value.
          || (isSuccessFactorsPage(channelType) && field.required && owned.listbox));
    }
    if (type === 'checkbox') field.checked = element.checked;
    fields.push(field);
  }
  // SuccessFactors validates this registration group on the server even
  // when the mandatory heading sits outside the native radios.
  const successFactorsVisibilityOptions = [
    'any company recruiter worldwide',
    'any company recruiter in my country/region of residence',
    'only recruiters managing jobs i apply to',
  ];
  for (const entry of radios.values()) {
    if (isSuccessFactorsPage() && entry.options.length === successFactorsVisibilityOptions.length
      && successFactorsVisibilityOptions.every(label => entry.options.some(option => normalizeInstructionText(option.label) === label))) {
      entry.label = 'Make My Profile Visible to';
      entry.required = true;
    }
    fields.push(entry);
  }
  // SAP UI5's date picker (SuccessFactors' «Geburtsdatum», Coop 2026-10-03):
  // a web component whose input lives in its shadow root, out of the loop above.
  for (const element of document.querySelectorAll('[ui5-date-picker]')) {
    if (element.hasAttribute('disabled') || element.hasAttribute('readonly') || !readable(element)) continue;
    const label = clean(element.getAttribute('accessible-name') || element.getAttribute('title') || labelFor(element));
    fields.push({
      id: idFor(element),
      kind: 'text',
      inputType: 'date',
      name: '',
      label,
      context: sectionContext(element), addressContext: ownedAddressContext(element),
      required: element.hasAttribute('required') || REQUIRED_LABEL.test(label) || hasRequiredMarker(element, label),
      value: clean(element.value || element.getAttribute('value') || ''),
      search: false,
      maxLength: null,
      accept: '',
      autocomplete: '',
      invalid: element.getAttribute('value-state') === 'Error',
      widget: 'ui5-date',
      datePattern: clean(element.getAttribute('format-pattern') || ''),
      placeholder: clean(element.getAttribute('placeholder') || ''),
    });
  }
  // ARIA radio groups without a native input (JOIN's option cards,
  // <div role="radio" aria-checked>): one field per group, its question from
  // the group's label or the heading before it, each option by its own text
  // without the "a"/"b" badge. Giro di prova 2026-10-01 ("Qual è il suo stato
  // di autorizzazione al lavoro per Svizzera?" read as no field at all).
  const ariaGroups = new Map();
  for (const element of document.querySelectorAll('[role="radio"]')) {
    if (element.tagName.toLowerCase() === 'input' || element.getAttribute('aria-disabled') === 'true' || !readable(element)) continue;
    const container = ariaRadioCluster(element) || element;
    const words = [];
    const walker = document.createTreeWalker(element, 4);
    for (let text = walker.nextNode(); text && words.length < 2; text = walker.nextNode()) {
      const value = clean(text.textContent);
      if (value.length > 1) words.push(value);
    }
    const label = clean(element.getAttribute('aria-label') || textOf(element.getAttribute('aria-labelledby')) || words.join(' — '));
    if (!label) continue;
    let entry = ariaGroups.get(container);
    if (!entry) {
      const question = clean(container.getAttribute('aria-label') || textOf(container.getAttribute('aria-labelledby'))) || groupQuestion(element)
        || (hasSingleQuestionContext(element) ? headingBefore(element) : '');
      entry = { id: idFor(container), kind: 'radio', ...dialogMeta(container), name: '', label: question, context: sectionContext(element), addressContext: ownedAddressContext(element), required: hasAriaRequired(container) || REQUIRED_LABEL.test(question) || hasRequiredMarker(container, question), value: '', options: [] };
      ariaGroups.set(container, entry);
    }
    entry.options.push({ value: label, label, aaId: idFor(element) });
    if (element.getAttribute('aria-checked') === 'true') entry.value = label;
  }
  for (const entry of ariaGroups.values()) if (entry.options.length) fields.push(entry);
  // Workday-style dropdowns are buttons that open a listbox (OfferOS
  // dom-fill, isListboxButton): a field whose options are read later by opening it.
  for (const element of document.querySelectorAll('button[aria-haspopup="listbox"], [role="button"][aria-haspopup="listbox"]')) {
    if (element.disabled || !readable(element)) continue;
    const label = labelFor(element);
    // The site's own language menu is not part of the application, nor any other menu of its header,
    // navigation or footer (Workday's «settingsSelectorButton», read as a field of every page of the form).
    if (/language.?selector|sprachauswahl/i.test(`${label} ${element.getAttribute('data-automation-id') || ''}`) || isSiteChromeControl(element)) continue;
    const fieldLabel = label === clean(element.innerText) ? groupQuestion(element) || label : label;
    // jQuery UI multiselect renders a visible button immediately after its
    // hidden native select. Require both the widget and the same labelled-by
    // owner; a neighboring unrelated select is not an option source.
    const native = element.previousElementSibling;
    const nativeSelect = element.classList.contains('ui-multiselect') && native?.tagName === 'SELECT'
      && native.id && native.getAttribute('aria-labelledby')
      && native.getAttribute('aria-labelledby') === element.getAttribute('aria-labelledby') ? native : null;
    const owned = ownedListFor(element);
    fields.push({
      id: idFor(element),
      kind: 'listbox',
      ...dialogMeta(element),
      inputType: 'listbox',
      form: formOf(element),
      formId: element.form || element.closest('form') ? idFor(element.form || element.closest('form')) : '',
      name: clean(element.getAttribute('name') || ''),
      label: fieldLabel,
      context: sectionContext(element), addressContext: ownedAddressContext(element),
      required: hasAriaRequired(element) || REQUIRED_LABEL.test(fieldLabel) || hasRequiredMarker(element, fieldLabel),
      value: nativeSelect ? [...nativeSelect.selectedOptions].map(option => clean(option.textContent)).join(', ') : clean(element.innerText || element.textContent),
      // Keep the control-to-popup relationship in the snapshot. Without it,
      // a page with more than one visible UBS/BrassRing list would make the
      // action runner search every option collection in the frame.
      ...(owned.ambiguous ? { ownedListAmbiguous: true } : {}),
      // Keep the declared popup id even before its listbox is mounted. The
      // lazy BrassRing popup is allowed to attach its visible options only
      // after the control is opened; the id still binds that later catalogue.
      ...(!owned.ambiguous && owned.id ? { ownedList: owned.id } : {}),
      ...(nativeSelect ? { widget: 'jquery-multiselect', nativeSelectId: nativeSelect.id,
        options: [...nativeSelect.options].filter(option => !option.matches(':disabled') && !option.closest('optgroup:disabled')).map(option => nativeOption(option, nativeSelect)),
        required: nativeSelect.required || hasAriaRequired(nativeSelect) || REQUIRED_LABEL.test(fieldLabel) } : {}),
      invalid: element.getAttribute('aria-invalid') === 'true',
    });
  }
  const identifiedElements = new Map([...document.querySelectorAll('[data-aa-id]')]
    .map(node => [node.getAttribute('data-aa-id'), node]));
  for (const field of fields) {
    const node = identifiedElements.get(field.id);
    if (node) Object.assign(field, applicationOwnershipFor(node));
  }
  // Resolve form ownership before the Pinpoint binder runs. Composite fields
  // (radio groups, date widgets and select proxies) can otherwise be left with
  // only a generated id and disappear from the applicant form's field set.
  for (const field of fields) {
    const native = field.nativeSelectId
      ? [...document.querySelectorAll('[id]')].filter(element => element.id === field.nativeSelectId) : null;
    const node = native
      ? (native.length === 1 && native[0].tagName === 'SELECT' ? native[0] : null)
      : identifiedElements.get(field.id);
    const form = node?.form || node?.closest?.('form');
    field.form = form ? forms.indexOf(form) : -1;
    field.formId = form ? idFor(form) : '';
  }
  let pinpointApplicantBinding = applyPinpointApplicantAddressOwnership();
  if (pinpointApplicantBinding?.fieldIds?.length) {
    const boundFieldIds = new Set(pinpointApplicantBinding.fieldIds);
    const applicantFields = fields.filter(field => boundFieldIds.has(field.id));
    // Never expose a partial binding: an incomplete DOM redraw must remain
    // unknown instead of silently dropping a required field from the form.
    if (applicantFields.length === boundFieldIds.size) {
      fields.splice(0, fields.length, ...applicantFields);
    } else {
      pinpointApplicantBinding = null;
    }
  }
  // A single address block in the applicant's native form can establish ownership
  // even when its fields have generic labels and no personal-information heading.
  const addressRole = (field) => {
    const token = String(field.autocomplete || '').trim().split(/\s+/).at(-1);
    if (['street-address', 'address-line1'].includes(token)) return 'street';
    if (token === 'address-level2') return 'city';
    if (token === 'postal-code') return 'postalCode';
    const caption = pinpointCaption(field);
    if (/^(?:address|street address|street|via|indirizzo|rue|adresse|stra(?:ss|ß)e)$/i.test(caption)
      || /^(?:street|address|via|indirizzo|rue|strasse|straße)\s*(?:\/|\s+(?:and|e|et|und|&)\s+)\s*(?:(?:the|il|la|le|die)\s+)?(?:house number|street number|number|nr\.?|no\.?|n[°ºo]?|numero(?: civico)?|hausnummer|nummer)$/i.test(caption)) return 'street';
    if (/^(?:house number|street number|civico|numero civico|hausnummer|numéro de rue)$/i.test(caption)) return 'house';
    if (/^(?:city|town|città|comune|località|ville|stadt|ort)$/i.test(caption)) return 'city';
    if (/^(?:zip(?: code)?|post\s*code|postal code|cap|code postal|plz|npa)$/i.test(caption)) return 'postalCode';
    return '';
  };
  const applicantBlockIdentityField = (field, kind) => {
    if (pinpointIdentityField(field, kind)) return true;
    const caption = pinpointCaption(field);
    const autocomplete = clean(field?.autocomplete || '');
    const fieldName = clean(field?.name || '');
    if (kind === 'email') return /^(?:e-?mail(?:\s*adresse)?|indirizzo\s+e-?mail|courriel)$/i.test(caption);
    if (kind === 'given') return autocomplete === 'given-name' || /^(?:given\s*name|vorname|pr[ée]nom|nome)$/i.test(caption);
    return autocomplete === 'family-name'
      || /^(?:family\s*name|nachname|familienname|cognome|nom(?:\s+de\s+famille)?)$/i.test(caption)
      || (/^name$/i.test(caption) && /(?:last|family|sur)_?name|nachname|cognome/i.test(fieldName));
  };
  const applicantAddressSection = /^(?:address|postal address|residential address|home address|applicant address|indirizzo|indirizzo di residenza|adresse|adresse personnelle|adresse postale|anschrift|adresse privat|wohnadresse)$/i;
  // Match both Référence and Références after folding each metadata value.
  const unrelatedAddress = /\b(?:emergency|billing|shipping|delivery|references?|referees?|employer|company|office|guardian|corrispondenza|fatturazione|emergenza|datore|azienda|referenze|facturation|employeur|arbeitgeber|notfall|rechnung)\b/i;
  for (const [formIndex] of forms.entries()) {
    const group = fields.filter(field => field.form === formIndex);
    if (!['given', 'family', 'email'].every(kind =>
      group.filter(field => applicantBlockIdentityField(field, kind)).length === 1)) continue;
    if (!group.some(field => field.kind === 'file'
      && /\b(?:cv|resume|curriculum|lebenslauf)\b/i.test(normalizeInstructionText(field.label)))) continue;
    const address = group.map((field, index) => ({ field, index, role: addressRole(field) })).filter(item => item.role);
    if (!['street', 'city', 'postalCode'].every(role => address.filter(item => item.role === role).length === 1)) continue;
    if (address.filter(item => item.role === 'house').length > 1 || address.at(-1).index - address[0].index > 6) continue;
    const containers = new Set(address.map(({ field }) =>
      identifiedElements.get(field.id)?.closest('fieldset, [role="group"]') || null));
    if (containers.size !== 1 || new Set(address.map(({ field }) => field.sectionGroupId || '')).size !== 1) continue;
    if (address.some(({ field }) => {
      const contract = field.addressContext;
      return !contract || contract.unknown || (contract.owners || []).length > 0
        || [field.sectionGroup, contract.section].some(value => value
          && !applicantAddressSection.test(normalizeInstructionText(value)))
        || [field.label, field.name, field.section, field.sectionGroup, contract.section, field.autocomplete]
          .some(value => unrelatedAddress.test(normalizeInstructionText(value)));
    })) continue;
    for (const { field } of address) {
      if (field.required) field.addressContext = { ...field.addressContext, owners: ['Personal information'] };
    }
  }
  // aria-hidden is about the accessibility tree, not about what is drawn: a button with it is still one to
  // press, but for two cases. Workday keeps its real submit, out of the tab order, next to a «click_filter»
  // overlay with the same name, and reads a click on the hidden one as a robot's. And what a page hides
  // while a modal dialog is open lies under that dialog.
  // Older portals (including Ticino's Rexx portal) render action controls as
  // plain links inside a styled `.css_button` wrapper. Keep the wrapper guard
  // so ordinary content links do not become buttons.
  // Older Umantis/Ticino postings expose the application opener as a native
  // `input[type=button]` with a JavaScript handler instead of an anchor or a
  // semantic `<button>` (the visible value can be «cliccando qui»). Keep it
  // in the action snapshot; portal.mjs applies the stricter route-bound
  // provenance check before it is ever clicked.
  const BUTTONS = 'button, input[type="submit"], input[type="image"], input[type="button"], a[role="button"], a[href], [role="button"], a[role="menuitem"]';
  const actionLink = (element) => element.tagName === 'A' && (Boolean(element.closest('.css_button')) || element.classList.contains('button') || element.classList.contains('btn'));
  // SuccessFactors Career Site Builder renders «Jetzt bewerben» as a dropdown
  // toggle; the actual entries («Jetzt bewerben», «Apply with LinkedIn») are
  // plain `role="menuitem"` links in the menu it opens. Mark the toggle, and
  // keep a menu item only while the toggle owning its menu reports itself
  // expanded, so closed menus and navigation menubars stay out of the snapshot.
  const DISCLOSURE_TOGGLE = '[aria-haspopup="true"], [aria-haspopup="menu"], [data-toggle="dropdown"], [data-bs-toggle="dropdown"]';
  // The snapshot's control budget, the share of it that opened menu items may
  // use, and the places reserved for application entries before either.
  const SNAPSHOT_BUTTON_BUDGET = 60;
  const MENU_ITEM_BUDGET = 20;
  const APPLICATION_ENTRY_RESERVE = 10;
  const disclosureToggle = (element) => element.matches(DISCLOSURE_TOGGLE);
  // The toggle that owns a menu item's menu, and only when it is proved: a
  // toggle whose aria-controls/aria-owns names a container of the item, or
  // the toggle that is the immediate previous sibling of the item's menu.
  // The second is the structural Bootstrap binding (`data-toggle="dropdown"`
  // acts on the next sibling) that Helsana's Career Site Builder page uses:
  // its «Jetzt bewerben» toggle has no aria-controls and is followed directly
  // by its `ul.dropdown-menu` (live page, 2026-11-10). Anything else, such as
  // a lone unrelated toggle elsewhere in the same card, owns nothing.
  const menuOwnerToggle = (element) => {
    const toggles = [...document.querySelectorAll(DISCLOSURE_TOGGLE)]
      .filter((candidate) => candidate !== element && !candidate.contains(element) && !element.contains(candidate));
    const menu = element.closest('[role="menu"], .dropdown-menu, ul, ol');
    if (!menu) return null;
    // Only ids from the item up to its own menu: a toggle naming the whole
    // card does not own one particular menu inside it.
    const menuIds = [];
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (node.id) menuIds.push(node.id);
      if (node === menu) break;
    }
    const named = toggles.filter((candidate) => ['aria-controls', 'aria-owns']
      .some((attribute) => String(candidate.getAttribute(attribute) || '').split(/\s+/).some((id) => menuIds.includes(id))));
    if (named.length) return named.length === 1 ? named[0] : null;
    return toggles.includes(menu.previousElementSibling) ? menu.previousElementSibling : null;
  };
  const openedMenuItem = (element) => element.getAttribute('role') === 'menuitem'
    && menuOwnerToggle(element)?.getAttribute('aria-expanded') === 'true';
  // A menu item near any disclosure toggle belongs to a disclosure menu.
  const disclosureMenuItem = (element) => {
    if (element.getAttribute('role') !== 'menuitem') return false;
    let depth = 0;
    for (let node = element.parentElement; node && node !== document.body && depth < 5; node = node.parentElement, depth += 1) {
      if ([...node.querySelectorAll(DISCLOSURE_TOGGLE)].some((candidate) => candidate !== element
        && !candidate.contains(element) && !element.contains(candidate))) return true;
    }
    return false;
  };
  // A candidate form whose send control is not a button (delapaix.ch: `<div class="send-candidatura-submit btn
  // btn-primary">Invia candidatura</div>` driven by a script). It counts as the form's submit only when it sits
  // INSIDE a form, is the innermost clickable thing there, looks like a control (button class, click handler,
  // tab stop) and says explicitly that it sends the application. A bare «Invia»/«Senden»/«Submit» is explicit
  // only in a form that holds the CV upload; a newsletter, search or booking control never reads as one.
  const SUBMIT_DIV_STRONG_RE = /^(?:invia(?:re)?(?: la)?(?: (?:tua|sua|vostra))? candidatura(?: ora)?|invia(?:re)? (?:il )?modulo di candidatura|(?:meine |ihre )?bewerbung (?:jetzt )?(?:absenden|senden|abschicken|einreichen)|bewerbung versenden|envoyer (?:ma |votre |la )?candidature|submit (?:your |my |the )?application|send (?:your |my |the )?application|enviar (?:mi |la |su )?(?:candidatura|solicitud))$/iu;
  const SUBMIT_DIV_BARE_RE = /^(?:invia(?:re)?|senden|absenden|envoyer|submit|send|enviar)$/iu;
  const SUBMIT_DIV_CLASS_RE = /(?:^|[\s_-])(?:btn|button|submit|send|invia)(?:$|[\s_-])/i;
  const submitControlTag = (element) => ['DIV', 'SPAN', 'P', 'LI', 'A', 'LABEL'].includes(element.tagName)
    && !(element.tagName === 'A' && element.getAttribute('href') !== null && !element.getAttribute('role'));
  const looksClickable = (element) => SUBMIT_DIV_CLASS_RE.test(String(element.getAttribute('class') || ''))
    || element.hasAttribute('onclick') || element.hasAttribute('tabindex');
  const submitControlText = (element) => {
    const name = clean(element.innerText || element.textContent);
    if (!name || name.length > 60) return false;
    if (SUBMIT_DIV_STRONG_RE.test(name)) return true;
    const form = element.closest('form');
    return SUBMIT_DIV_BARE_RE.test(name) && Boolean((form || document)?.querySelector('input[type="file"]'));
  };
  const formSubmitOutsideForm = (element) => !element.closest('form')
    && (element.classList.contains('formSubmit')
      || (element.id === 'submit' && element.classList.contains('ui-button')))
    && Boolean(document.querySelector('.formControl, input[type="file"]'));
  const submitControlShape = (element) => submitControlTag(element) && !element.matches(BUTTONS)
    && (Boolean(element.closest('form')) || formSubmitOutsideForm(element))
    && looksClickable(element) && submitControlText(element);
  const submitControlCandidate = (element) => submitControlShape(element)
    // The innermost control: a wrapper that holds a real button/input or another candidate is not the control.
    && !element.querySelector(BUTTONS)
    && ![...element.querySelectorAll('div, span, p, li, a')].some(submitControlShape);
  const actionControl = (element) => element.tagName !== 'A' || element.getAttribute('role') === 'button' || actionLink(element)
    || openedMenuItem(element);
  const buttonName = (element) => {
    const imageSubmit = element.matches('input[type="image"]');
    const imageLabels = imageSubmit
      ? [element.getAttribute('alt'), ...[...(element.labels || [])].map(textOf)]
      : [];
    return [
      ...imageLabels,
      // `innerText` is the rendered label in a browser. JSDOM does not expose
      // it, so inspect text content before accessibility attributes; normalize
      // each candidate first so whitespace does not hide a later useful value.
      element.innerText,
      element.textContent,
      element.value,
      element.getAttribute('aria-label'),
      element.getAttribute('title'),
      // SuccessFactors attachment controls can have no visible glyph text; their
      // accessible name points to visually hidden text through `aria-labelledby`.
      (element.getAttribute('aria-labelledby') || '').split(/\s+/).map(textOf).filter(Boolean).join(' '),
    ].map(clean).find(Boolean) || '';
  };
  const pinpointFormChrome = (element) => {
    if (!pinpointApplicantBinding) return false;
    const form = element.form || element.closest?.('form');
    if (!form || forms.indexOf(form) !== pinpointApplicantBinding.form) return false;
    const label = clean(buttonName(element)).normalize('NFKC').replace(/[.!:;]+$/u, '').trim();
    return PINPOINT_FORM_CHROME_RE.test(label);
  };
  const buttonAccessibleLabel = (element) => {
    const labelledBy = (element.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(textOf)
      .filter(Boolean)
      .join(' ');
    if (element.matches('input[type="image"]')) {
      return clean([
        labelledBy,
        element.getAttribute('aria-label'),
        element.getAttribute('alt'),
        ...[...(element.labels || [])].map(textOf),
        element.getAttribute('title'),
      ].filter(Boolean).join(' '));
    }
    return clean(labelledBy || element.getAttribute('aria-label') || element.getAttribute('title') || '');
  };
  const VACANCY_CARD_SELECTOR = 'article, li, [role="listitem"], [data-job-id], [data-vacancy-id], [data-posting-id], [class*="job-card"], [class*="job-listing"], [class*="job-detail"], [class*="vacancy-card"], [class*="vacancy-listing"], [class*="vacancy-detail"]';
  const applicationEntryLabel = (value) => {
    const label = clean(value);
    return (/^applica(?: ora| adesso| subito)?$/i.test(label)
      || /(?:^|\s)[([{«»“”‘’"'›•*-]*(?:apply(?:-now)?|bewerben|bewerbung starten|zur bewerbung|candidati|candidarsi|invia (?:la (?:tua|sua) )?candidatura|invii la sua candidatura|inviate (?:la (?:vostra|sua) )?candidatura|candidatura\s+online|postuler|postulez|je postule)[.!?:,;)\]}«»›“”‘’"']*(?=\s|$)/i.test(label))
      && !/(?:später|spaeter|\blater\b|più tardi|piu tardi|plus tard|merken)/i.test(label);
  };
  const fileContext = (element) => {
    for (let node = element.parentElement, depth = 0; node && depth < 6; node = node.parentElement, depth += 1) {
      const text = clean(node.innerText || node.textContent);
      if (text.length <= 500 && /\.(?:pdf|docx?|rtf|odt)\b/i.test(text)) return text;
    }
    return '';
  };
  // What a control says for itself about a notice: the label bound to it by `for`, never a heading or a
  // text around it, and whether pressing it, as an anchor, takes the page off the form.
  const leavesDocument = (element) => {
    if (element.tagName !== 'A') return false;
    if (!['', '_self'].includes((element.getAttribute('target') || '').toLowerCase())) return true;
    const raw = element.getAttribute('href');
    if (raw === null || /^\s*javascript:/i.test(raw)) return false;
    try {
      const url = new URL(raw, document.baseURI);
      return !raw.includes('#') || `${url.origin}${url.pathname}${url.search}` !== `${location.origin}${location.pathname}${location.search}`;
    } catch { return true; }
  };
  const noticeMetadata = (element) => {
    const bound = element.id && document.getElementById(element.id) === element
      ? [...document.querySelectorAll('label[for]')].filter((label) => label.htmlFor === element.id) : [];
    const ownLabel = clean(bound.map((label) => label.innerText || label.textContent).join(' '));
    return { form: forms.indexOf(element.form || element.closest('form')), ...(ownLabel ? { ownLabel } : {}), ...(leavesDocument(element) ? { leavesDocument: true } : {}) };
  };
  const hiddenFromPeople = (element) => Boolean(element.closest('[aria-hidden="true"]'));
  const visibleDialogs = [...document.querySelectorAll(DIALOG_SELECTOR)].filter(visible);
  const visibilityMetadata = (element) => ({
    ariaHidden: hiddenFromPeople(element),
    behindDialog: visibleDialogs.length > 0 && !visibleDialogs.some((dialog) => dialog.contains(element)),
  });
  const underClickFilter = (element) => {
    if (!hiddenFromPeople(element) || !(Number(element.getAttribute('tabindex')) < 0)) return false;
    const name = buttonName(element);
    return Boolean(name) && [...(element.parentElement?.querySelectorAll(BUTTONS) || [])]
      .some((other) => other !== element && actionControl(other) && !hiddenFromPeople(other) && visible(other) && buttonName(other) === name);
  };
  const openModal = [...document.querySelectorAll('[aria-modal="true"]')].find(visible) || null;
  const behindModal = (element) => Boolean(openModal) && !openModal.contains(element) && hiddenFromPeople(element);
  // Keep the text of site chrome/search/cookie controls apart from `buttons`
  // and `links`: ordinary header anchors are deliberately excluded there.
  const chromeControlLabels = new Set();
  const addChromeControlLabel = (label) => {
    const text = clean(label);
    if (text && chromeControlLabels.size < 120) chromeControlLabels.add(text);
  };
  for (const element of document.querySelectorAll(`${BUTTONS}, input, select, textarea, [role="combobox"]`)) {
    if (!visible(element) || behindModal(element)
      || !(isSiteChromeControl(element) || isSiteGlobalSearchField(element) || cookieSurfaceFor(element))) continue;
    const buttonLike = element.matches(BUTTONS);
    for (const label of buttonLike
      ? [buttonName(element), buttonAccessibleLabel(element)]
      : [labelFor(element), element.getAttribute('aria-label'), element.getAttribute('title'), element.getAttribute('placeholder')]) {
      addChromeControlLabel(label);
    }
  }
  // Text around an external Apply link comes first from a bounded job card.
  // Never collect a form, dialog, or an entire listing page as vacancy
  // evidence. Action toolbars wrapped in `<ul><li><a>Apply</a></li></ul>`
  // only repeat the button label, so keep walking up to the enclosing card or
  // fall back to a fieldless single-vacancy detail root with one visible CTA
  // and one visible H1.
  const hasVisibleInteractiveFormOrDialog = (root) => [...root.querySelectorAll('form, [role="form"], dialog, [role="dialog"]')]
    .some((node) => visible(node)
      && !behindModal(node)
      && !cookieSurfaceFor(node)
      && (node.getAttribute('role') || '').toLowerCase() !== 'search'
      && !node.matches('header form, nav form, footer form'));
  const vacancyContext = (element) => {
    const buttonText = clean(buttonName(element));
    if (!applicationEntryLabel(buttonText) || element.closest('form, [role="form"], dialog, [role="dialog"]')) return '';
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (node.matches(VACANCY_CARD_SELECTOR)) {
        const text = clean(node.innerText || node.textContent);
        if (node.matches('li, [role="listitem"]') && text === buttonText) continue;
        if (node.querySelector('form, [role="form"], dialog, [role="dialog"]')) return '';
        return text.length <= 700 ? text : '';
      }
      if (node.matches('body, main, [role="main"]')) break;
    }
    if (isSiteChromeControl(element) || pinpointFormChrome(element)) return '';
    const detailRoot = element.closest('main, [role="main"]') || document.body;
    if (!detailRoot || hasVisibleInteractiveFormOrDialog(detailRoot)) return '';
    const visibleEntries = [...detailRoot.querySelectorAll(BUTTONS)]
      .filter((node) => visible(node) && !behindModal(node) && !isSiteChromeControl(node) && !pinpointFormChrome(node) && applicationEntryLabel(buttonName(node)));
    if (visibleEntries.length !== 1 || visibleEntries[0] !== element) return '';
    const mainHeadings = [...new Set([...detailRoot.querySelectorAll('h1, [role="heading"][aria-level="1"]')]
      .filter((node) => visible(node) && !behindModal(node) && !isSiteChromeControl(node))
      .map((node) => clean(node.innerText || node.textContent))
      .filter(Boolean))];
    if (mainHeadings.length !== 1) return '';
    const docTitle = clean(document.title || '');
    const titleParts = docTitle && docTitle.toLowerCase().includes(mainHeadings[0].toLowerCase())
      ? [docTitle]
      : [mainHeadings[0], docTitle];
    return [...titleParts, buttonText].filter(Boolean).join(' · ').slice(0, 700);
  };
  const vacancyContextMetadata = (element) => {
    const context = vacancyContext(element);
    return context ? { vacancyContext: context } : {};
  };
  const candidateButtons = [...new Set([...document.querySelectorAll(`${BUTTONS}, form div, form span, form p, form li, form a, span.formSubmit, .ui-button[id="submit"]`)]
    .filter((element) => element.matches(BUTTONS) || submitControlCandidate(element)))]
    .filter((element) => (visible(element) && !underClickFilter(element) && !behindModal(element) && element.getAttribute('aria-haspopup') !== 'listbox')
      && (actionControl(element) || !element.matches(BUTTONS)))
    .map((element) => ({
      ...(() => {
        const cookieSurface = cookieSurfaceFor(element);
        if (!cookieSurface) return {};
        const cookieContainerText = cookieContainerTextFor(element);
        return { cookieSurface, ...(cookieContainerText ? { cookieContainerText } : {}) };
      })(),
      ...visibilityMetadata(element),
      // Consent confirmation compares this action with a later snapshot.
      // Keep the physical node identity so duplicate DOM ids cannot be
      // mistaken for the opener after a redraw or reorder.
      documentInstance,
      controlInstance: controlInstanceFor(element),
      id: idFor(element),
      // The generated data-aa-id is kept on the DOM node between snapshots;
      // expose it explicitly so upload-trigger identity survives object
      // replacement and form redraws.
      uploadTriggerDiscriminator: idFor(element),
      domId: clean(element.getAttribute('id') || ''),
      name: clean(element.getAttribute('name') || ''),
      label: buttonAccessibleLabel(element),
      title: clean(element.getAttribute('title') || ''),
      ariaLabel: clean(element.getAttribute('aria-label') || ''),
      dataAutomationId: clean(element.getAttribute('data-automation-id') || ''),
      ...dialogMeta(element),
      text: buttonName(element),
      section: headingBefore(element),
      ...applicationOwnershipFor(element),
      ...vacancyContextMetadata(element),
      // SuccessFactors can render the CV trigger as an icon-only button. Keep
      // the nearby label/section text so the runner can select it only when
      // the document context is explicit.
      context: clean([...new Set([sectionContext(element), zoneText(element), buttonAccessibleLabel(element)].filter(Boolean))].join(' · ')),
      fileContext: fileContext(element),
      disabled: Boolean(element.disabled) || element.getAttribute('aria-disabled') === 'true'
        || element.classList.contains('ui-state-disabled'),
      href: element.tagName === 'A' && /^https?:/.test(element.href || '') ? element.href : '',
      ...(() => {
        const ownerForm = element.form || element.closest('form') || null;
        const hasSubmitterFormAction = element.hasAttribute('formaction');
        const submitterFormActionAttribute = hasSubmitterFormAction ? element.getAttribute('formaction') : null;
        const hasSubmitterFormMethod = element.hasAttribute('formmethod');
        const submitterFormMethodAttribute = hasSubmitterFormMethod ? element.getAttribute('formmethod') : null;
        const hasSubmitterFormTarget = element.hasAttribute('formtarget');
        const submitterFormTargetAttribute = hasSubmitterFormTarget ? element.getAttribute('formtarget') : null;
        const formAction = ownerForm ? String(ownerForm.action || '') : '';
        const submitterFormAction = hasSubmitterFormAction
          ? (typeof element.formAction === 'string'
            ? String(element.formAction || new URL(submitterFormActionAttribute || '', document.baseURI).href)
            : new URL(submitterFormActionAttribute || '', document.baseURI).href)
          : formAction;
        const formMethod = ownerForm ? String(ownerForm.method || 'get').toLowerCase() : '';
        const submitterFormMethod = hasSubmitterFormMethod
          ? String(element.formMethod || formMethod || 'get').toLowerCase()
          : formMethod;
        const formTarget = ownerForm ? String(ownerForm.target || '').toLowerCase() : '';
        const submitterFormTarget = hasSubmitterFormTarget
          ? String(element.formTarget || '').toLowerCase()
          : formTarget;
        return {
          formId: ownerForm ? idFor(ownerForm) : '',
          formInstance: ownerForm ? controlInstanceFor(ownerForm) : '',
          formAction,
          formActionAttribute: ownerForm ? ownerForm.getAttribute('action') : null,
          formMethod,
          formMethodAttribute: ownerForm ? ownerForm.getAttribute('method') : null,
          formTarget,
          formTargetAttribute: ownerForm ? ownerForm.getAttribute('target') : null,
          hasSubmitterFormAction,
          submitterFormActionAttribute,
          submitterFormAction,
          hasSubmitterFormMethod,
          submitterFormMethodAttribute,
          submitterFormMethod,
          hasSubmitterFormTarget,
          submitterFormTargetAttribute,
          submitterFormTarget,
        };
      })(),
      ...(isSiteChromeControl(element) || pinpointFormChrome(element) ? { chrome: true } : {}),
      ...(disclosureToggle(element) ? { popup: true } : {}),
      ...(openedMenuItem(element) ? { menuItem: true } : {}),
      ...noticeMetadata(element),
    }))
    .filter((button) => button.text);
  // The snapshot keeps at most 60 controls. Application entries («Jetzt
  // bewerben», «Apply») get their places first, wherever they are in the
  // DOM; the rest fill the budget in document order, with opened menu items
  // limited to a fixed share. Neither a long menu nor a long page can push
  // the posting's own Apply out of the snapshot. Document order is kept.
  const buttons = (() => {
    const kept = new Set();
    for (const button of candidateButtons) {
      if (kept.size >= APPLICATION_ENTRY_RESERVE) break;
      if (applicationEntryLabel(button.text)) kept.add(button);
    }
    let menuItems = [...kept].filter((button) => button.menuItem).length;
    for (const button of candidateButtons) {
      if (kept.size >= SNAPSHOT_BUTTON_BUDGET) break;
      if (kept.has(button)) continue;
      if (button.menuItem) {
        if (menuItems >= MENU_ITEM_BUDGET) continue;
        menuItems += 1;
      }
      kept.add(button);
    }
    return candidateButtons.filter((button) => kept.has(button));
  })();
  // A plain link is no button, so that no button search meets an ordinary link, yet a required notice can
  // be printed as one. Read apart with its target: portal.mjs can verify a unique external Apply handoff.
  const links = [...document.querySelectorAll('a[href]')]
    .filter((element) => !actionControl(element) && visible(element) && !behindModal(element) && !isSiteChromeControl(element) && buttonName(element)
      // An item of a disclosure menu that is closed, or whose owner toggle is
      // not proved, is no page link either: only its opened menu exposes it.
      && !disclosureMenuItem(element))
    .slice(0, 60)
    .map((element) => ({
      ...visibilityMetadata(element),
      ...dialogMeta(element),
      documentInstance,
      controlInstance: controlInstanceFor(element),
      id: idFor(element),
      text: buttonName(element),
      label: buttonAccessibleLabel(element),
      title: clean(element.getAttribute('title') || ''),
      ariaLabel: clean(element.getAttribute('aria-label') || ''),
      href: /^https?:/.test(element.href || '') ? element.href : '',
      ...vacancyContextMetadata(element),
      ...noticeMetadata(element),
      ...(pinpointFormChrome(element) ? { chrome: true } : {}),
    }));
  // Saved after the buttons got their ids too, or the next scan hands them out again.
  document.documentElement.setAttribute('data-aa-counter', String(counter));
  // Only a CAPTCHA a person must act on counts (career-ops: fill, and hand
  // the human step over). Invisible reCAPTCHA/hCaptcha badges, present on
  // most Lever and Greenhouse forms from the start, are not a challenge.
  const answered = (name) => {
    const responses = [...document.querySelectorAll(`[name="${name}"]`)];
    return responses.length > 0 && responses.every((field) => String(field.value || '').trim());
  };
  // Cloudflare's managed challenge can be a page-level interstitial rather
  // than a visible Turnstile iframe. Its error copy is the only rendered
  // control on the page (ALTEN, 2026-10-27), so without this branch it is
  // mistaken for a custom application widget and sent to the agent.
  const CLOUDFLARE_PAGE_CHALLENGE_RE = /(?:performing security verification|checking your browser(?: before accessing)?|verifying you are human|why is this verification taking longer|this verification can take longer|enable javascript and cookies to continue|just a moment|attention required|security verification|perch[eé] questa verifica richiede pi[ùu] tempo|la verifica pu[òo] richiedere pi[ùu] tempo|warum dauert diese verifizierung l[aä]nger|diese verifizierung kann .* l[aä]nger dauern|pourquoi cette v[eé]rification prend[- ]elle plus de temps|cette v[eé]rification peut prendre plus de temps)/i;
  const CLOUDFLARE_PAGE_MARKER_SELECTOR = [
    '#challenge-running', '#challenge-stage', '#challenge-spinner', '#challenge-error-text',
    'form#challenge-form', '.cf-challenge', '#cf-chl-widget', '[data-testid="challenge-stage"]',
    '[data-cf-challenge]',
  ].join(', ');
  const CLOUDFLARE_INTERSTITIAL_CONTEXT_RE = /^(?:cloudflare\s+)?(?:just a moment(?:\.\.\.)?|attention required(?:\s*\|\s*cloudflare)?|security verification|checking your browser(?:\.\.\.)?|verifying you are human(?:\.\.\.)?|enable javascript and cookies to continue|verifica(?:zione)? di sicurezza|v[eé]rification de s[eé]curit[eé]|sicherheits(?:überprüfung|prüfung))$/i;
  // A normal Cloudflare-proxied page may load the JS-detection script. The
  // orchestrated challenge routes are the page-level interstitial signal; do
  // not classify every /cdn-cgi/challenge-platform/ request as a CAPTCHA.
  const CLOUDFLARE_CHALLENGE_SCRIPT_RE = /\/cdn-cgi\/challenge-platform\/(?:[^/]+\/)*orchestrate\/(?:chl_page|managed|interactive|jsch)(?:\/|[?#])/i;
  const pageText = String(document.body?.innerText || '').slice(0, 12_000);
  const pageChallengeCopy = CLOUDFLARE_PAGE_CHALLENGE_RE.test(`${document.title} ${pageText}`);
  const visibleCloudflareMarker = [...document.querySelectorAll(CLOUDFLARE_PAGE_MARKER_SELECTOR)].some(shown);
  const visibleInterstitialContext = CLOUDFLARE_INTERSTITIAL_CONTEXT_RE.test(clean(document.title))
    || [...document.querySelectorAll('h1, h2, [role="heading"], [id*="challenge" i], [class*="cf-challenge" i]')]
      .some((element) => shown(element) && CLOUDFLARE_INTERSTITIAL_CONTEXT_RE.test(clean(element.innerText || element.textContent)));
  const hasCloudflareChallengeScript = [...document.scripts].some((script) => CLOUDFLARE_CHALLENGE_SCRIPT_RE.test(
    String(script.getAttribute('src') || script.src || ''),
  ));
  const hasCloudflareChallengeToken = /(?:^|[?&])__cf_chl_(?:tk|rt_tk)=/i.test(String(location.search || ''));
  const hasCloudflareChallengeRuntime = Boolean(window._cf_chl_opt || window.__cf_chl_tk);
  const cloudflarePageChallenge = visibleCloudflareMarker
    || (pageChallengeCopy && visibleInterstitialContext)
    || hasCloudflareChallengeScript
    || hasCloudflareChallengeToken
    || hasCloudflareChallengeRuntime;
  const IMAGE_CAPTCHA_FIELD_RE = /(?:digita|inserisci|scrivi|riporta|copia|ricopia|type|enter|write|copy|solve|match|saisissez|entrez|tapez|recopiez|geben\s+sie|tippen\s+sie).{0,50}(?:(?:testo|caratteri|codice|cifre|lettere|parola|text|characters?|code|digits?|letters?|word|zeichen|buchstaben|ziffern|wort|texte|caracteres|chiffres).{0,50}(?:immagine|figura|riquadro|sopra|sotto|mostrat[oa]|image|picture|photo|box|above|below|shown|displayed|bild|grafik|oben|unten|ci-(?:dessus|dessous)|affiche)|(?:immagine|figura|sopra|sotto|below|above|shown|image|picture|bild).{0,35}(?:testo|caratteri|codice|cifre|lettere|text|characters?|code|digits?|letters?|zeichen))|\b(?:type\s+below\s+image\s+text|image\s+verification\s+(?:text|code)|security\s+(?:code|check)\s+image|testo\s+(?:nell['’]|d[ei]ll['’]|sotto\s+l['’])?\s*immagine|codice\s+(?:di\s+sicurezza\s+)?(?:nell['’]|d[ei]ll['’])?\s*immagine|codice\s+di\s+verifica\s+(?:visivo|immagine))\b|\b(?:cap[\s._-]*tcha|re-?captcha|h-?captcha|anti-?bot|human\s+verification|verify\s+(?:that\s+)?(?:you\s+are|you're)\s+human)\b/i;
  const CAPTCHA_EXPERIENCE_RE = /\b(?:years?\s+(?:of\s+)?experience|anni\s+di\s+esperienza|experience\s+(?:with|in|using|building|implementing)|esperienza\s+(?:con|su|nell)|have\s+you\s+(?:ever\s+)?(?:used|built|implemented|integrated)|hai\s+(?:mai\s+)?(?:usato|implementato|integrato))\b/i;
  const imageCaptcha = fields.some((field) => field.kind === 'text'
    && (
      /\bcaptcha\b/i.test(String(field.section || ''))
      || (!CAPTCHA_EXPERIENCE_RE.test(`${field.label || ''} ${field.placeholder || ''} ${field.ariaLabel || ''}`)
        && IMAGE_CAPTCHA_FIELD_RE.test(`${field.label || ''} ${field.placeholder || ''} ${field.ariaLabel || ''} ${field.name || ''}`))
    ));
  const captcha = [...document.querySelectorAll('iframe')].some((frame) => {
    const src = String(frame.getAttribute('src') || '');
    const rect = frame.getBoundingClientRect();
    const shown = rect.width > 40 && rect.height > 40 && window.getComputedStyle(frame).visibility !== 'hidden';
    if (!shown) return false;
    if (/recaptcha\/(api2|enterprise)\/anchor/.test(src)) return !/size=invisible/.test(src) && !answered('g-recaptcha-response');
    if (/recaptcha\/(api2|enterprise)\/bframe/.test(src)) return !answered('g-recaptcha-response');
    if (/hcaptcha\.com/.test(src)) return /frame=(challenge|checkbox)(?!-invisible)/.test(src) && !answered('h-captcha-response');
    // Cloudflare Turnstile: keep a full-page challenge or block in the captcha
    // path so the extension can wait for it and unresolved cases hand off.
    if (/challenges\.cloudflare\.com/.test(src)) return !answered('cf-turnstile-response');
    return /captcha-delivery\.com/.test(src);
  }) || cloudflarePageChallenge || imageCaptcha;
  const passwordVisible = [...document.querySelectorAll('input[type="password"]')].some(visible)
    || fields.some((field) => field.inputType === 'password');
  // The form's own validation messages, read back to the planner when a page does not advance.
  // A framework's route announcer is no message on the form: Next.js reads the
  // page title as role="alert" (JOIN, 2026-10-01). Only the announcer itself is
  // left out: a visually hidden validation message still counts (review of #10707).
  const ROUTE_ANNOUNCER = '#__next-route-announcer__, next-route-announcer, #gatsby-announcer, [id*="route-announcer" i]';
  // Rendered, whatever its size: a message styled for screen readers only
  // (1 px, or 0) is still the form's reason (second review of #10707).
  const rendered = (element) => (typeof element.checkVisibility === 'function'
    ? element.checkVisibility({ visibilityProperty: true })
    : window.getComputedStyle(element).display !== 'none' && window.getComputedStyle(element).visibility !== 'hidden');
  const errors = [...new Set([...document.querySelectorAll('[role="alert"], [data-automation-id*="error" i], [class*="error-message" i], [class*="errorMessage"], .error, .invalid-feedback, .check_form_error_message, .messagetext_errortext, .form_messagetext_errortext, .form_content_error, .form_error_boundary')]
    .filter((element) => rendered(element) && !element.closest(ROUTE_ANNOUNCER))
    .map((element) => clean(element.innerText || element.textContent).slice(0, 160))
    .filter(Boolean))].slice(0, 8);
  // A page with SEVERAL forms at once (an employer's «lavora con noi» with a newsletter, a search or a booking form in
  // the footer) owns the application in the form PROVED to be the application: the one that holds the CV upload (an
  // «Apply» button alone proves nothing: wizards put it in any step). A rendered, unrelated sibling form (neither
  // containing nor contained by it, with no upload) is not part of it: its fields and buttons are left out of the
  // snapshot, so its «privacy» box is neither ticked as the application's consent nor asked to the candidate.
  // Without that proof nothing is left out.
  const renderedForm = (form) => (form.getClientRects().length > 0 || form.getBoundingClientRect().width > 0) && !form.closest('[hidden], [inert]');
  const foreignFormIds = (() => {
    const forms = [...document.querySelectorAll('form')].filter(renderedForm);
    if (forms.length < 2) return new Set();
    const ownsApplication = (form) => Boolean(form.querySelector('input[type="file"]'));
    const application = forms.filter(ownsApplication);
    if (!application.length) return new Set();
    const foreign = new Set(forms
      .filter((form) => !application.includes(form)
        && !application.some((own) => own.contains(form) || form.contains(own)))
      .map((form) => idFor(form)));
    // idFor may have numbered a form that had no field: the next scan must not hand that id out again.
    document.documentElement.setAttribute('data-aa-counter', String(counter));
    return foreign;
  })();
  const inApplicationScope = (item) => !item?.formId || !foreignFormIds.has(item.formId);
  const transient = (node) => node.matches('[role="alert" i], [aria-live], progress, [role="progressbar" i]')
    || [...node.attributes].some(({ name, value }) =>
      /error|invalid|valid|progress|step-indicator/i.test(name)
      || (/^(?:class|id|data-)/i.test(name) && /error|invalid|valid|progress|step-indicator/i.test(value)));
  const stableText = (node) => {
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType !== 1 || transient(node) || node.matches('[hidden], [aria-hidden="true"], script, style, select, textarea')) return '';
    return [...node.childNodes].map(stableText).join('');
  };
  const stableElement = (node) => {
    for (let parent = node; parent; parent = parent.parentElement) {
      if (transient(parent)) return false;
    }
    return visible(node);
  };
  const stableLabel = (node) => stableElement(node) ? stableText(node) : '';
  const normalizeShadowText = (text) => clean(text
    .replace(/\b(?:pagina|page|seite|step|passo|étape)\s*\d+\s*(?:di|of|von|sur|de|\/)\s*\d+\b/giu, '')
    .replace(/(?<![\p{L}\p{N}])\d+(?![\p{L}\p{N}])/gu, ' '));
  const shadowLabels = [
    ...[...document.querySelectorAll('label')].map(stableLabel),
    ...[...document.querySelectorAll('input, select, textarea, [role][aria-label], [role][aria-labelledby]')]
      .filter(stableElement).flatMap((control) => [
        control.getAttribute('aria-label'),
        ...(control.getAttribute('aria-labelledby') || '').split(/\s+/)
          .map((id) => document.getElementById(id)).filter(Boolean).map(stableLabel),
      ]),
  ].filter(Boolean).map(normalizeShadowText).filter(Boolean);
  const shadowText = [...document.querySelectorAll('h1, h2, h3, legend')]
    .map(stableLabel).map(normalizeShadowText).filter(Boolean).concat(shadowLabels).join(' ');
  return {
    url: location.href,
    pageMarker,
    shadowText,
    shadowLabels,
    workdayApplicationSurface,
    title: document.title,
    fields: foreignFormIds.size ? fields.filter(inApplicationScope) : fields,
    buttons: foreignFormIds.size ? buttons.filter(inApplicationScope) : buttons,
    links,
    ...(chromeControlLabels.size ? { chromeControlLabels: [...chromeControlLabels] } : {}),
    ...(pinpointApplicantBinding ? { pinpointApplicationBinding: pinpointApplicantBinding } : {}),
    dialogs: [...document.querySelectorAll(DIALOG_SELECTOR)].filter(visible).map(dialog => dialogMeta(dialog)),
    captcha,
    passwordVisible,
    errors,
    text: clean(document.body?.innerText || '').slice(0, 300) + ' ' + clean(document.body?.innerText || '').slice(-600),
  };
}
/* eslint-enable no-undef */

// What a list shows before anything is chosen: «Select One», «Bitte auswählen», «Seleziona», «Aucune sélection».
export const LIST_PROMPT_RE = /^(bitte (aus)?wählen|please select|select|seleziona(re)?|sélectionne[rz]?|choisi(r|ssez)|aucune\s+(?:sélection|selection)(?:née|nee)?|keine\s+auswahl|no\s+selection|nothing\s+selected)\b/i;

/** Open a listbox button, read its owned options, close it again. */
const PROMPT_OPTION_SELECTOR = '[data-automation-id="promptOption"], [data-automation-id="selectOption"]';
const SEARCH_PROMPT_SELECTOR = 'input[data-automation-id="searchBox"], input[type="search"], input[placeholder*="search" i]';
const SEARCH_PROMPT_VISIBLE_SELECTOR = 'input[data-automation-id="searchBox"]:visible, input[type="search"]:visible, input[placeholder*="search" i]:visible';

async function visibleLocator(locator) {
  if (!locator) return false;
  if (typeof locator.count === 'function' && typeof locator.nth === 'function') {
    const count = await locator.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const node = locator.nth(index);
      if (typeof node?.isVisible === 'function') {
        if (await node.isVisible().catch(() => false)) return true;
      } else {
        return true;
      }
    }
    if (count > 0) return false;
  }
  const first = typeof locator.first === 'function' ? locator.first() : null;
  if (typeof first?.isVisible === 'function') return await first.isVisible().catch(() => false);
  if (typeof locator?.count === 'function') return (await locator.count().catch(() => 0)) > 0;
  return false;
}

async function readOptionsFromLocator(options, timeoutMs) {
  if (!options) return [];
  const first = typeof options.first === 'function' ? options.first() : null;
  if (first && typeof first.waitFor === 'function') {
    const ready = await first.waitFor({ state: 'visible', timeout: timeoutMs }).then(() => true, () => false);
    if (!ready) return [];
  }
  const raw = typeof options.allInnerTexts === 'function' ? await options.allInnerTexts().catch(() => []) : [];
  return raw.map((text) => text.replace(/\s+/g, ' ').trim()).filter((label) => label && !LIST_PROMPT_RE.test(label));
}

async function readPopupListCatalogue(frame, { trigger, list = null, hasOwnedList = false, primaryTimeoutMs = 8000 } = {}) {
  try {
    await trigger.click({ timeout: 5000 });
    const hasList = list ? await list.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false) : false;
    if (!hasList && hasOwnedList) {
      await trigger.press('Escape').catch(() => {});
      return { options: [], searchablePrompt: false };
    }
    const roleOptions = hasList ? list.locator('[role="option"]') : frame.locator('[role="option"]:visible');
    let labels = await readOptionsFromLocator(roleOptions, primaryTimeoutMs);
    if (!labels.length) {
      // Workday searchable/prompt picklists can render promptOption nodes or a
      // search input popup instead of flat ARIA role="option" rows.
      const promptOptions = hasList
        ? list.locator(PROMPT_OPTION_SELECTOR)
        : frame.locator(`${PROMPT_OPTION_SELECTOR.split(', ').map((s) => `${s}:visible`).join(', ')}`);
      labels = await readOptionsFromLocator(promptOptions, 1500);
    }
    if (labels.length) {
      await trigger.press('Escape').catch(() => {});
      return { options: labels.map((label) => ({ value: label, label })), searchablePrompt: false };
    }
    const searchInput = hasList ? list.locator(SEARCH_PROMPT_SELECTOR) : frame.locator(SEARCH_PROMPT_VISIBLE_SELECTOR);
    const searchablePrompt = await visibleLocator(searchInput);
    await trigger.press('Escape').catch(() => {});
    return { options: [], searchablePrompt };
  } catch {
    await frame.page?.()?.keyboard?.press('Escape').catch(() => {});
    return { options: [], searchablePrompt: false };
  }
}

async function readListboxCatalogue(frame, fieldOrAaId) {
  const field = typeof fieldOrAaId === 'object' ? fieldOrAaId : { id: fieldOrAaId };
  if (field?.ownedListAmbiguous) return { options: [], searchablePrompt: false };
  const first = (locator) => (typeof locator?.first === 'function' ? locator.first() : locator);
  const button = first(frame.locator(`[data-aa-id="${field.id}"]`));
  const ownedList = field?.ownedList
    ? first(frame.locator(`[id="${String(field.ownedList).replace(/["\\]/g, '\\$&')}"]`))
    : null;
  // Only the open list, but all of it: Workday keeps the options of a list
  // opened before in the DOM (hidden), and a long list scrolls.
  const list = ownedList || frame.locator('[role="listbox"]:visible').last();
  return readPopupListCatalogue(frame, { trigger: button, list, hasOwnedList: Boolean(ownedList) });
}

export async function readListboxOptions(frame, fieldOrAaId) {
  return (await readListboxCatalogue(frame, fieldOrAaId)).options;
}

/**
 * A select-like combobox's options: opened, read from the list it owns once
 * they have loaded (SuccessFactors fetches them, up to ~4 s), closed again.
 * The prompt («Bitte auswählen») is no option.
 */
async function readOwnedListCatalogue(frame, field) {
  if (field?.ownedListAmbiguous || !field?.ownedList) return { options: [], searchablePrompt: false };
  const first = (locator) => (typeof locator?.first === 'function' ? locator.first() : locator);
  const input = first(frame.locator(`[data-aa-id="${field.id}"]`));
  const list = first(frame.locator(`[id="${String(field.ownedList).replace(/["\\]/g, '\\$&')}"]`));
  return readPopupListCatalogue(frame, { trigger: input, list, hasOwnedList: true });
}

async function readDocuwareAutocompleteCatalogue(frame, field) {
  const first = (locator) => (typeof locator?.first === 'function' ? locator.first() : locator);
  const input = first(frame.locator(`[data-aa-id="${field.id}"]`));
  const trigger = first(input.locator(
    'xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " formControl ")][1]//button[contains(concat(" ", normalize-space(@class), " "), " ac-button ")]',
  ));
  try {
    await trigger.click({ timeout: 5000 });
    const list = frame.locator('.dw-autocomplete ul.select-list:visible').last();
    const hasList = await list.waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false);
    if (!hasList) {
      await trigger.press('Escape').catch(() => {});
      return { options: [], searchablePrompt: false };
    }
    const labels = await readOptionsFromLocator(list.locator('li:visible'), 4000);
    await trigger.press('Escape').catch(() => {});
    if (await list.isVisible().catch(() => false)) {
      await trigger.click({ timeout: 2000 }).catch(() => {});
    }
    return { options: labels.map((label) => ({ value: label, label })), searchablePrompt: false };
  } catch {
    await frame.page?.()?.keyboard?.press('Escape').catch(() => {});
    return { options: [], searchablePrompt: false };
  }
}

export async function readOwnedListOptions(frame, field) {
  return (await readOwnedListCatalogue(frame, field)).options;
}

/**
 * Same-origin frames are scanned too; each frame's fields carry its index.
 * `listboxOptions` opens every listbox to read its options: only for a page
 * about to be planned, since the Escape that closes a list also closes a modal
 * (Workday's apply dialog).
 */
const portalChannelTypes = new WeakMap();

/** Pass the already validated ATS classification to pages on this context.
 * Branded SuccessFactors tenants have employer hosts, so the page URL alone
 * cannot identify the portal reliably. */
export function registerPortalChannelType(context, channelType) {
  if (context && String(channelType || '').trim()) portalChannelTypes.set(context, String(channelType).trim());
}

/** Read a visible Turnstile iframe even when a closed shadow root hides it from document queries. */
export function unresolvedTurnstileFrame(iframe) {
  const rect = iframe.getBoundingClientRect();
  const style = iframe.ownerDocument.defaultView.getComputedStyle(iframe);
  if (rect.width <= 40 || rect.height <= 40 || style.visibility === 'hidden' || style.display === 'none') return false;
  const root = iframe.getRootNode();
  const host = root.host || iframe;
  const widget = host.closest('.cf-turnstile, [data-sitekey]') || host.parentElement;
  // A token belonging to another widget must not hide this unsolved challenge.
  const responses = widget ? [...widget.querySelectorAll('input[name="cf-turnstile-response"]')] : [];
  return responses.length !== 1 || !String(responses[0].value || '').trim();
}

function isTurnstileFrame(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'challenges.cloudflare.com';
  } catch { return false; }
}

export async function extractFields(page, { listboxOptions = true, channelType = '', includeHidden = false } = {}) {
  const frames = page.frames();
  const result = { url: page.url(), pageMarker: '', workdayApplicationSurface: false, fields: [], buttons: [], links: [], chromeControlLabels: [], dialogs: [], captcha: false, passwordVisible: false, errors: [], text: '', frames: [] };
  const context = typeof page.context === 'function' ? page.context() : null;
  const pageMarkers = [];
  const shadowText = [];
  const shadowLabels = [];
  const effectiveChannelType = String(channelType || portalChannelTypes.get(context) || '').trim();
  for (const [index, frame] of frames.entries()) {
    if (index > 0 && isTurnstileFrame(frame.url())) {
      try {
        const element = await frame.frameElement();
        result.captcha ||= await element.evaluate(unresolvedTurnstileFrame);
      } catch { /* A detached challenge is re-evaluated on the next snapshot. */ }
      continue;
    }
    if (index > 0 && /recaptcha|hcaptcha|challenges\.cloudflare|turnstile|captcha-delivery|doubleclick|googletagmanager|youtube|vimeo/i.test(frame.url())) continue;
    let snapshot;
    try {
      const evaluateArgs = includeHidden
        ? { channelType: effectiveChannelType, includeHidden: true }
        : { channelType: effectiveChannelType };
      snapshot = await frame.evaluate(extractFieldsInPage, evaluateArgs);
    } catch {
      continue; // cross-origin or detached
    }
    for (const field of listboxOptions && !includeHidden ? snapshot.fields.filter((item) => (item.kind === 'listbox' && item.widget !== 'jquery-multiselect') || (item.selectLike && item.widget !== 'jquery-selectmenu')).slice(0, 15) : []) {
      const catalogue = field.widget === 'docuware-autocomplete'
        ? await readDocuwareAutocompleteCatalogue(frame, field)
        : field.selectLike
          ? await readOwnedListCatalogue(frame, field)
          : await readListboxCatalogue(frame, field);
      field.options = catalogue.options;
      if (catalogue.searchablePrompt && !catalogue.options.length) field.searchablePrompt = true;
    }
    result.frames.push({ index, url: snapshot.url });
    result.workdayApplicationSurface ||= snapshot.workdayApplicationSurface === true;
    if (index === 0 || snapshot.fields.length > 0 || snapshot.buttons.length > 0) {
      // A portal can keep the application inside an iframe while the parent
      // URL and the iframe's control labels stay the same across wizard steps.
      shadowText.push(snapshot.shadowText || '');
      shadowLabels.push(...(snapshot.shadowLabels || []));
      pageMarkers.push({
        frame: index,
        url: snapshot.url || '',
        marker: snapshot.pageMarker || '',
      });
    }
    result.fields.push(...snapshot.fields.map((field) => ({ ...field, frame: index })));
    result.buttons.push(...snapshot.buttons.map((button) => ({
      ...button,
      frame: index,
      // Bind later dispatch to the same URL observed by the in-frame snapshot.
      frameUrl: String(snapshot.url || ''),
      // Keep the page route from the same extraction; a later live URL is not
      // evidence that this control still belongs to the selected posting.
      pageUrl: String(result.url || ''),
    })));
    result.links.push(...(snapshot.links || []).map((link) => ({ ...link, frame: index })));
    result.chromeControlLabels.push(...(snapshot.chromeControlLabels || []));
    result.dialogs.push(...(snapshot.dialogs || []).map((dialog) => ({ ...dialog, frame: index })));
    result.captcha ||= snapshot.captcha;
    result.passwordVisible ||= snapshot.passwordVisible;
    result.errors.push(...snapshot.errors);
    if (index === 0) {
      result.text = snapshot.text;
      const protocol = await frame.evaluate(readPortalProtocolInPage).catch(() => null);
      if (avatureProtocolMatches(protocol, snapshot.url)) result.protocol = protocol;
    }
  }
  // «Strasse» beside a «Hausnummer»: each field learns that the other exists (the planner sends the street name only).
  markStreetHouseNumberPairs(result.fields);
  result.pageMarker = JSON.stringify(pageMarkers);
  result.shadowPageMarkers = pageMarkers;
  result.shadowText = shadowText.filter(Boolean).join(' ');
  result.shadowLabels = shadowLabels;
  result.chromeControlLabels = [...new Set(result.chromeControlLabels)];
  if (!result.chromeControlLabels.length) delete result.chromeControlLabels;
  return result;
}
