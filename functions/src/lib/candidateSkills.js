/**
 * The skill list a candidate keeps for the match with an ad, as the page writes it
 * (components/community/JobCvFitMatcher.tsx) and the server stores it (saveCandidateJobProfileSkills in
 * functions/index.js). A list over a limit is refused and the page says so: nothing is ever cut (owner rule of
 * 2027-01-01; until then the 41st skill and the 1001st character went missing without a word).
 *
 * Pure JavaScript, no Node or browser API: imported by both sides.
 */

/** Well over what a CV lists: a limit against abuse, not one a person should meet. */
export const MAX_CANDIDATE_SKILLS = 200;
export const MAX_CANDIDATE_SKILL_CHARS = 200;

/** One entry on one line. */
const tidy = (skill) => skill.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

/** The entries without empty ones and repetitions, in their order. All of them. */
export function distinctSkills(skills) {
  const seen = new Set();
  return skills.map(tidy).filter((skill) => {
    const key = skill.toLocaleLowerCase();
    if (!skill || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Why a list cannot be stored, or null.
 * @param {string[]} skills as distinctSkills gives them
 * @returns {{reason: 'too_many'|'too_long', count: number, max: number} | null}
 */
export function candidateSkillsProblem(skills) {
  if (skills.length > MAX_CANDIDATE_SKILLS) return { reason: 'too_many', count: skills.length, max: MAX_CANDIDATE_SKILLS };
  const longest = Math.max(0, ...skills.map((skill) => skill.length));
  return longest > MAX_CANDIDATE_SKILL_CHARS ? { reason: 'too_long', count: longest, max: MAX_CANDIDATE_SKILL_CHARS } : null;
}
