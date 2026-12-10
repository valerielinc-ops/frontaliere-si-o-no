// French «chef» also describes non-kitchen roles (chef de projet, chef de rang).
// Use culinary job titles for both the cook profession and the cook sector.
export const CULINARY_ROLE_TITLE = /\b(?:(?:(?:capo[ -]?)?cuoc(?:o|a|hi|he)|pizzaiol[oaie]|cuisini(?:er|[èe]re)s?|(?:küchen|kuechen)chef(?:in)?|k(?:och|öchin|öche|öchinnen)|(?:allein|bei|diät|jung|hilfs)koch|cooks?)\b|(?:head|executive|pastry|sous)[\s-]+chef\b|chef[\s-]+de[\s-]+(?:partie|cuisine)\b|chef[\s-]+di[\s-]+(?:cucina|partita)\b|commis[\s-]+de[\s-]+cuisine\b)/iu;

// Wider restaurant/hospitality classifications also include front-of-house titles.
export const HOSPITALITY_CHEF_TITLE = new RegExp(
  `${CULINARY_ROLE_TITLE.source}|\\bchef[\\s-]+de[\\s-]+(?:rang|r[ée]ception)\\b`,
  'iu',
);

/** @param {RegExp} context */
export function hospitalityRoleOr(context) {
  return new RegExp(`${HOSPITALITY_CHEF_TITLE.source}|${context.source}`, 'iu');
}
