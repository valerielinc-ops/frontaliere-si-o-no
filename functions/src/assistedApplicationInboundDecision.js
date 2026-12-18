/**
 * assistedApplicationInboundDecision.js — the decision model's second look at an employer's e-mail
 * (use `inbox` of decisionModel.js, one switch: DECISION_USE_INBOX off | shadow | on).
 *
 * It runs after the rules and the classifier of today, and only where they are weak: the classifier says
 * `other`, or the classifier and the rules disagree. Everything else is left alone.
 *
 *   off     the model is never asked.
 *   shadow  asked and recorded next to today's category (decision_shadow); the category does not change.
 *   on      the category changes only when the model clears the threshold of its use, and never to
 *           `auto_acknowledgement` for a sender that is not authenticated (a forged «received» is the one
 *           wrong answer that costs). The caller keeps every order effect behind its own proofs: a category
 *           that only the model gave never settles a submission (see `settlesOrder`).
 *
 * The model answers one question with the categories of INBOUND_CATEGORIES (decisionQuestions.js).
 */

import { decide as defaultDecide } from './lib/decisionModel.js';
import { INBOUND_MAIL_QUESTIONS } from './lib/decisionQuestions.js';
import { knownValuesOf, recipientNamesOf } from './lib/decisionKnown.js';

export const INBOUND_DECISION_USE = 'inbox';
/** The longest message text sent: decisionModel.js refuses more than 8 000 characters after cleaning. */
export const INBOUND_DECISION_MAX_CHARS = 7_500;

/** The model is asked only when today's answer is `other` or the classifier and the rules disagree. */
export function needsSecondLook(classification, rules) {
  const category = classification?.category;
  return category === 'other' || (Boolean(rules?.category) && category !== rules.category);
}

/** The text of the message as the model gets it: subject and body, no addresses (the sender is not its business). */
export function inboundDecisionText(message) {
  return `Subject: ${String(message?.subject || '')}\n\n${String(message?.text || '')}`.slice(0, INBOUND_DECISION_MAX_CHARS);
}

/**
 * @param {object} args
 * @param {object} args.message parsed message (parseMimeMessage)
 * @param {{category: string}} args.classification what the classifier answered
 * @param {{category: string}} args.rules what the rules answered
 * @param {boolean} args.authenticated the sender passed the authentication check
 * @param {string} [args.orderId]
 * @param {string} [args.locale]
 * @param {() => Promise<object>|object} [args.loadKnown] the personal values of the order (a function: it runs only when the use is on)
 * @param {object} [deps] `decide` and its own overrides (tests)
 * @returns {Promise<{category: string, confidence: number, provider: string}|null>} the category to use instead, or null to keep today's
 */
export async function secondLookCategory({ message, classification, rules, authenticated, orderId = '', locale = '', loadKnown = null }, deps = {}) {
  try {
    if (!needsSecondLook(classification, rules)) return null;
    const { decide = defaultDecide, ...decideDeps } = deps;
    const recipientNames = recipientNamesOf(message?.headers);
    const answers = await decide({
      text: inboundDecisionText(message),
      questions: INBOUND_MAIL_QUESTIONS,
      use: INBOUND_DECISION_USE,
      locale,
      known: async () => {
        const base = loadKnown ? await loadKnown() : {};
        return [knownValuesOf(base?.order, base?.profile, { identity: base?.identity, recipientNames })];
      },
      ref: orderId,
      rules: { category: classification?.category },
    }, decideDeps);
    const answer = answers?.category;
    if (!answer || typeof answer.answer !== 'string') return null;
    if (answer.answer === classification.category) return null;
    if (answer.answer === 'auto_acknowledgement' && !authenticated) return null;
    return { category: answer.answer, confidence: answer.confidence, provider: answer.provider };
  } catch {
    // The model is an extra look: whatever goes wrong, today's answer stands.
    return null;
  }
}

/**
 * Whether a category may settle the order's submission. A category the model alone gave never does: the
 * rules (or the classifier before the model) must say the same thing.
 */
export function settlesOrder({ modelCategory, recordedCategory, rulesCategory }) {
  return !modelCategory || rulesCategory === recordedCategory;
}
