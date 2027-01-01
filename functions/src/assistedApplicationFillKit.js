import { addressContextContract } from './lib/addressContextContract.js';
/**
 * The fill kit of one order, for the owner's browser extension
 * (scripts/assisted-application/extension). Owner decision 2026-10-01: when
 * a portal refuses the robot (JOIN's invisible reCAPTCHA), Valerie sends the
 * application herself — the candidate paid for the sending — and the
 * extension types for her what the portal runner would have typed, leaving
 * her the final click.
 *
 * The same sources as the runner (scripts/assisted-application/lib/submit.mjs):
 * the candidate with their review-page edits (candidateWithEdits), the CV
 * facts, the approved answers, and first of all the answers the runner put
 * on this very portal in its last pass (`portalAnswers`, worded as the
 * portal asks). The documents travel as signed links the extension downloads.
 */

import { LETTER_FILE_LABEL, applicationFileName } from './assistedApplicationAiDraftCore.js';
import { candidateQuestionAnswerKey, candidateWithEdits, questionsForCandidate } from './assistedApplicationCandidateEdits.js';
import { extraDocumentFileName } from './assistedApplicationExtraDocuments.js';
import { isoDateOf, isOngoingPeriod, parseEndpoint } from './lib/cvPeriod.js';
import { permitStatement, printedPermitText } from './lib/permitStatus.js';
import { operationalAnswerForOption, operationalQuestionTopic, withOperationalQuestionAnswers } from './assistedApplicationOperationalAnswers.js';
import { portalAnswerForApplication } from './lib/portalQuestionMapping.js';
import { countryCodeOfLabel, countryLabelForCode, formatInternationalPhone, phoneCountryLabel } from './lib/phoneNormalization.js';

const text = (value, max = 500) => String(value ?? '').trim().slice(0, max);

/** Pick a latest job only when every dated job has a comparable, explicit end. */
function latestPosition(profile) {
  const jobs = (Array.isArray(profile?.experience) ? profile.experience : [])
    .filter((item) => item?.kind === 'job' && text(item?.role, 200));
  if (!jobs.length) return '';
  const dated = jobs.map((item) => {
    const rawEnd = text(item?.end, 40);
    const periodEndpoint = isOngoingPeriod(item?.start, rawEnd) ? 'ongoing' : parseEndpoint(rawEnd);
    const fullDate = !periodEndpoint && isoDateOf(rawEnd);
    const endpoint = periodEndpoint || (fullDate ? {
      year: Number(fullDate.slice(0, 4)), month: Number(fullDate.slice(5, 7)),
    } : null);
    return endpoint ? { role: text(item.role, 200), endpoint } : null;
  });
  if (dated.some((item) => !item)) return '';
  const ongoing = dated.filter((item) => item.endpoint === 'ongoing');
  if (ongoing.length) return ongoing.length === 1 ? ongoing[0].role : '';
  const latestYear = Math.max(...dated.map((item) => item.endpoint.year));
  const latestYearJobs = dated.filter((item) => item.endpoint.year === latestYear);
  if (latestYearJobs.length === 1) return latestYearJobs[0].role;
  // A year alone cannot order two roles within the same year.
  if (latestYearJobs.some((item) => !item.endpoint.month)) return '';
  const latestMonth = Math.max(...latestYearJobs.map((item) => item.endpoint.month));
  const latestMonthJobs = latestYearJobs.filter((item) => item.endpoint.month === latestMonth);
  return latestMonthJobs.length === 1 ? latestMonthJobs[0].role : '';
}

function applicationAnswer(question, answer) {
  return text(portalAnswerForApplication(question, operationalAnswerForOption(question, answer) || answer), 2000);
}

/**
 * @param {{orderId:string, order?:object, draft?:object, flow?:object,
 *   documents?:{cv?:{url:string, extension?:string}|null, coverLetter?:{url:string}|null,
 *     extra?:Array<{slot:string, label:string, kind:string, keywords?:string[], files:Array<{url:string, detectedType:string}>}>}}} input
 * @returns {object} the kit (no secret: what the extension types and attaches)
 */
export function buildFillKit({ orderId, order = {}, draft = {}, flow = {}, documents = {} }) {
  const { identity, profile, answers, personal, platformFacts, candidateAnswerDefaultSuppressionIds,
    candidateAnswerSuppressedQuestionContracts } = candidateWithEdits({ order, draft, flow });
  const address = profile.address || {};
  const language = LETTER_FILE_LABEL[draft.language] ? draft.language : 'it';
  const questions = questionsForCandidate(draft.questions, profile, answers, flow.questionAnswers, draft);
  const { answers: projectedAnswers, defaults } = withOperationalQuestionAnswers(questions, answers, {
    locale: language, facts: platformFacts, suppressDefaultQuestionIds: candidateAnswerDefaultSuppressionIds,
    candidateAnswerSuppressedQuestionContracts,
  });
  // Keep the runner's portal wording and owner, with a current candidate
  // correction taking precedence over a previous answer to that exact scope.
  const fromPortal = (draft.portalAnswers?.answers || [])
    .map((item) => ({ ...item, question: item?.applicationQuestion || item?.question, answer: item?.answer, source: item?.source || 'portal', current: false }));
  const fromDraft = questions
    .map((question) => ({
      ...question,
      questionAnswerKey: candidateQuestionAnswerKey(question),
      question: question.applicationQuestion || question.question,
      answer: applicationAnswer(question, projectedAnswers[question.id]),
      source: defaults[question.id]?.source || 'answers',
      operational: Boolean(operationalQuestionTopic(question)),
      current: Object.hasOwn(flow.answers || {}, question.id)
        || Object.hasOwn(flow.questionAnswers || {}, candidateQuestionAnswerKey(question)),
    }));
  const boundedAnswer = item => ({
    question: text(item.question, 300), answer: text(item.answer, 2000), source: text(item.source, 20),
    ...(text(item.context, 240) ? { context: text(item.context, 240) } : {}),
    ...(text(item.section, 240) ? { section: text(item.section, 240) } : {}),
    ...(text(item.autocomplete, 100) ? { autocomplete: text(item.autocomplete, 100) } : {}),
    ...(item.current === true && Object.hasOwn(item, 'addressContext') ? { current: true } : {}),
    ...(Object.hasOwn(item, 'addressContext') ? { addressContext: addressContextContract(item) } : {}),
  });
  const scopeKey = item => JSON.stringify([item.question.toLowerCase(), item.context || '', item.section || '', item.autocomplete || '',
    Object.hasOwn(item, 'addressContext') ? item.addressContext : 'missing']);
  const declared = fromDraft.filter(item => item.answer || Object.hasOwn(flow.answers || {}, item.id)
    || (item.questionAnswerKey && Object.hasOwn(flow.questionAnswers || {}, item.questionAnswerKey)));
  const current = declared.filter(item => item.question && item.answer);
  // An explicitly cleared field blocks the past value without sending an
  // empty answer. A never-answered question does not erase prior evidence.
  const currentKeys = new Set(declared.map(scopeKey));
  const previous = fromPortal.filter(item => !currentKeys.has(scopeKey(item)));
  const seen = new Set();
  const operationalCurrent = current.filter(item => item.operational);
  const kitAnswers = [...operationalCurrent, ...current, ...previous]
    .map(boundedAnswer)
    .filter((item) => {
      const key = JSON.stringify([scopeKey(item), item.source, item.answer]);
      if (!item.question || !item.answer || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 60);
  const motivation = Object.fromEntries((draft.formAnswers || []).map((field) => [field?.key, field?.value]));
  const locationCountry = countryLabelForCode(countryCodeOfLabel(profile.location), language);
  const canonicalAddress = {
    ...address,
    // A location suffix is an explicit country statement; an empty value must
    // stay empty so a generic «Land» field cannot inherit a stale portal answer.
    country: text(address.country || locationCountry, 100),
  };
  const languages = (Array.isArray(profile.languages) ? profile.languages : [])
    .slice(0, 12)
    .map((item) => ({ language: text(item?.language, 60), level: text(item?.level, 60) }))
    .filter((item) => item.language);
  const education = (Array.isArray(profile.education) ? profile.education : [])
    .slice(0, 6)
    .map((item) => ({ degree: text(item?.degree, 200), institution: text(item?.institution, 200) }))
    .filter((item) => item.degree || item.institution);
  // Keep the validated ATS kind with the owner handoff. An employer-branded
  // SuccessFactors page cannot identify itself from its hostname alone; when
  // the draft or redirect already carries the ATS kind, the extension passes
  // it to the same field classifier as the portal runner.
  const channelType = text(flow.channelType || draft.channel?.via || draft.channel?.type, 40);
  return {
    version: 1,
    orderId,
    applyUrl: text(draft.channel?.applyUrl || draft.job?.applyUrl, 2000),
    channelType,
    job: { title: text(draft.job?.title || order.jobTitle, 200), company: text(order.companyName, 200) },
    language,
    identity: {
      firstName: text(identity.firstName, 100),
      lastName: text(identity.lastName, 100),
      fullName: text(identity.name, 200),
      email: text(identity.email, 200),
      phone: text(formatInternationalPhone(identity.phone), 40),
      phoneCountry: text(phoneCountryLabel(identity.phone, language), 100),
      location: text(profile.location, 200),
      address: {
        street: text(canonicalAddress.street, 200),
        postalCode: text(canonicalAddress.postalCode, 20),
        city: text(canonicalAddress.city, 100),
        country: canonicalAddress.country,
      },
      linkedin: text(profile.linkedin, 300),
      website: text(profile.website, 300),
      github: text(profile.github, 300),
      publications: text(profile.publications, 300),
    },
    profile: {
      // In a form the extension reads (parseDate reads only numeric dates).
      dateOfBirth: text(isoDateOf(profile.dateOfBirth) || profile.dateOfBirth, 20),
      // The profile-derived form of address is a bounded form-fill preference,
      // never a candidate fact or a confirmed-question ledger entry.
      formOfAddress: text(personal?.salutation, 40),
      nationality: text(profile.nationality, 100),
      // The status the candidate chose, as the portal planner's sentence; nothing chosen: the CV's own words.
      workPermit: text(profile.permitStatus ? permitStatement(profile.permitStatus, language) : printedPermitText(profile.workPermit), 200),
      availability: text(profile.availability, 200),
      salary: text(answers.salary_expectation, 200),
      languages,
      education,
      latestPosition: text(latestPosition(profile), 200),
    },
    answers: kitAnswers,
    texts: {
      coverLetter: text(draft.coverLetter?.text, 8000),
      motivationShort: text(motivation.motivationShort, 2000),
      whyCompany: text(motivation.whyCompany, 2000),
    },
    documents: {
      // The file names the runner gives them (lib/submit.mjs, applicationFileName).
      cv: documents.cv?.url ? { url: documents.cv.url, fileName: applicationFileName('cv', { name: identity.name, language, extension: documents.cv.extension || 'pdf' }) } : null,
      coverLetter: documents.coverLetter?.url ? { url: documents.coverLetter.url, fileName: applicationFileName('letter', { name: identity.name, language, extension: 'pdf' }) } : null,
      // The requested documents (school reports, test results…) the candidate gave, by form slot.
      extra: (documents.extra || []).map((document) => {
        const files = (document.files || []).filter((file) => file?.url);
        return {
          slot: text(document.slot, 20),
          label: text(document.label, 160),
          kind: text(document.kind, 30),
          keywords: (document.keywords || []).map((word) => text(word, 40)).filter(Boolean).slice(0, 12),
          files: files.map((file, index) => ({ url: file.url, fileName: extraDocumentFileName({ originalName: file.name, label: document.label, index, count: files.length, name: identity.name, type: file.detectedType }) })),
        };
      }).filter((document) => document.slot && document.files.length),
    },
  };
}
