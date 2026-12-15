// French «chef» also describes non-kitchen roles (chef de projet, chef de rang).
// Use culinary job titles for both the cook profession and the cook sector.
export const CULINARY_ROLE_TITLE = /\b(?:(?:(?:capo[ -]?)?cuoc(?:o|a|hi|he)|pizzaiol[oaie]|cuisini(?:er|(?:[èe]|e\u0300)re)s?|k(?:ü|u\u0308|ue)chenchef(?:in)?|(?:allein|bei|di(?:ä|a\u0308)t|jung|hilfs)?k(?:och|(?:ö|o\u0308)(?:chin|che|chinnen))|cooks?)\b|(?:head|executive|pastry|sous)[\s-]+chef\b|chef[\s-]+de[\s-]+(?:partie|cuisine)\b|chef[\s-]+di[\s-]+(?:cucina|partita)\b|chef[\s-]+p(?:[âa]|a\u0302)tissi(?:er|(?:[èe]|e\u0300)re)s?\b|commis[\s-]+de[\s-]+cuisine\b)/iu;

// Wider restaurant/hospitality classifications also include front-of-house titles.
export const HOSPITALITY_CHEF_TITLE = new RegExp(
  `${CULINARY_ROLE_TITLE.source}|\\bchef[\\s-]+(?:de[\\s-]+(?:rang|r(?:[ée]|e\\u0301)ception)|sommelier)\\b`,
  'iu',
);

/** @param {RegExp} context */
export function hospitalityRoleOr(context) {
  return new RegExp(`${HOSPITALITY_CHEF_TITLE.source}|${context.source}`, 'iu');
}
