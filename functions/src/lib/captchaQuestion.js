/**
 * Shared detector for CAPTCHA / anti-bot verification challenges that must NEVER
 * be surfaced as candidate-answered questions (`submit_needs_candidate` /
 * `needs_candidate_action`), and instead require an automated `captcha` owner
 * takeover (`handoff('captcha')`).
 */

const CAPTCHA_WIDGET_TERM_RE = /\b(?:cap[\s._-]*tcha|re-?captcha|h-?captcha|funcaptcha|arkose|geetest|cloudflare\s+turnstile|turnstile\s+challenge)\b/i;

const CAPTCHA_ANTI_BOT_PHRASE_RE = /\b(?:anti-?bot\s+(?:check|challenge|verification)|human\s+verification|verify\s+(?:that\s+)?(?:you\s+are|you're)\s+human|i\s+am\s+not\s+a\s+robot|non\s+sono\s+un\s+robot|verifica\s+(?:di\s+sicurezza|che\s+sei\s+umano)|controllo\s+anti-?bot)\b/i;

const VISUAL_CAPTCHA_PROMPT_RE = new RegExp(
  [
    // Action verb + text/code/characters + image/below/above (in either noun order).
    String.raw`(?:digita|inserisci|scrivi|riporta|copia|ricopia|type|enter|write|copy|solve|match|saisissez|entrez|tapez|recopiez|geben\s+sie|tippen\s+sie).{0,50}(?:(?:testo|caratteri|codice|cifre|lettere|parola|text|characters?|code|digits?|letters?|word|zeichen|buchstaben|ziffern|wort|texte|caracteres|chiffres).{0,50}(?:immagine|figura|riquadro|sopra|sotto|mostrat[oa]|image|picture|photo|box|above|below|shown|displayed|bild|grafik|oben|unten|ci-(?:dessus|dessous)|affiche)|(?:immagine|figura|sopra|sotto|below|above|shown|image|picture|bild).{0,35}(?:testo|caratteri|codice|cifre|lettere|text|characters?|code|digits?|letters?|zeichen))`,
    // Direct visual verification labels (e.g., Zoho "Type below image text", IT/DE/FR labels).
    String.raw`\b(?:type\s+below\s+image\s+text|image\s+verification\s+(?:text|code)|security\s+(?:code|check)\s+image|testo\s+(?:nell['’]|d[ei]ll['’]|sotto\s+l['’])?\s*immagine|codice\s+(?:di\s+sicurezza\s+)?(?:nell['’]|d[ei]ll['’])?\s*immagine|codice\s+di\s+verifica\s+(?:visivo|immagine))\b`,
  ].join('|'),
  'i',
);

const CAPTCHA_CONTEXT_RE = /^(?:captcha|security\s+verification|human\s+verification|verifica\s+(?:captcha|di\s+sicurezza))$/i;

const CAPTCHA_WIDGET_IDENTIFIER_RE = /^(?:\$captcha|g-recaptcha(?:-response)?|h-captcha(?:-response)?|cf-turnstile(?:-response)?|captcha(?:[_-]?(?:input|text|code|field|answer|response|solution))?)$/i;

const CAPTCHA_EXPERIENCE_GUARD_RE = /\b(?:years?\s+(?:of\s+)?experience|anni\s+di\s+esperienza|experience\s+(?:with|in|using|building|implementing)|esperienza\s+(?:con|su|nell)|have\s+you\s+(?:ever\s+)?(?:used|built|implemented|integrated)|hai\s+(?:mai\s+)?(?:usato|implementato|integrato)|familiarity\s+with|proficiency\s+(?:with|in)|conoscenza\s+d[ei])\b/i;

/**
 * Combined regex exported for portal field extraction (`extractFieldsInPage`) and
 * shared runner checks so field classification and question filtering agree on
 * image CAPTCHA challenges.
 */
export const IMAGE_CAPTCHA_FIELD_PROMPT_RE = new RegExp(
  `${CAPTCHA_WIDGET_TERM_RE.source}|${CAPTCHA_ANTI_BOT_PHRASE_RE.source}|${VISUAL_CAPTCHA_PROMPT_RE.source}`,
  'i',
);

function collectStrings(input) {
  if (typeof input === 'string') return { primary: [input], contexts: [], identifiers: [] };
  if (!input || typeof input !== 'object') return { primary: [], contexts: [], identifiers: [] };
  const field = input.field && typeof input.field === 'object' ? input.field : null;
  const primary = [
    input.question,
    input.label,
    input.applicationQuestion,
    input.placeholder,
    input.ariaLabel,
    input.hint,
    input.reason,
    field?.label,
    field?.placeholder,
    field?.ariaLabel,
  ].filter(v => typeof v === 'string' && v.trim());
  const contexts = [
    input.context,
    input.section,
    field?.section,
  ].filter(v => typeof v === 'string' && v.trim());
  const identifiers = [
    input.id,
    input.fieldId,
    input.domId,
    input.name,
    field?.id,
    field?.domId,
    field?.name,
  ].filter(v => typeof v === 'string' && v.trim());
  return { primary, contexts, identifiers };
}

/**
 * Returns true if the string or question/field descriptor represents a CAPTCHA
 * or human/anti-bot visual verification challenge.
 *
 * Skill/experience questions mentioning CAPTCHA (e.g. "Experience with reCAPTCHA")
 * are excluded unless accompanied by an explicit CAPTCHA section or widget ID.
 */
export function isCaptchaQuestion(input) {
  const { primary, contexts, identifiers } = collectStrings(input);
  const allText = [...primary, ...contexts].join(' ').trim();
  const hasExplicitContext = contexts.some(c => CAPTCHA_CONTEXT_RE.test(c.trim()) || /\bcaptcha\b/i.test(c));
  const hasWidgetId = identifiers.some(id => CAPTCHA_WIDGET_IDENTIFIER_RE.test(id.trim()));
  if (hasExplicitContext || hasWidgetId) return true;
  if (!allText && identifiers.length === 0) return false;
  if (CAPTCHA_EXPERIENCE_GUARD_RE.test(allText)) return false;
  const combined = [...primary, ...identifiers].join(' ');
  return (
    CAPTCHA_WIDGET_TERM_RE.test(combined)
    || CAPTCHA_ANTI_BOT_PHRASE_RE.test(combined)
    || VISUAL_CAPTCHA_PROMPT_RE.test(primary.join(' '))
  );
}
