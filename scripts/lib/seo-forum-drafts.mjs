const migrationSources = [
  'https://www.sem.admin.ch/it/permesso-g-ue-aels-per-frontalieri',
  'https://www4.ti.ch/di/spop/stranieri/richiesta-nuovo-g/',
];

const mentionsPermitG = /\b(?:permit|permesso|permis)\s+g\b|\bg[ -]+permit\b|\bbewilligung\s+g\b/i;
const mentionsCrossBorder = /\b(?:cross[ -]border|frontaliere|frontalieri|frontalier[s]?|grenzg[aä]nger)\b/i;
const mentionsItaly = /\b(?:italy|italia|italie|italien)\b/i;
const mentionsTicino = /\b(?:ticino|tessin|lugano|mendrisio|chiasso|locarno|bellinzona)\b/i;
const euCitizenship = /^(?:(?:i am|i['’]m) an? (?:eu|efta) (?:citizen|national)|sono cittadin[oa] (?:ue|aels|italian[oa]))$/i;
const italyResidence = /^(?:i (?:live|reside) in italy|(?:vivo|risiedo) in italia)$/i;
const ticinoEmployment = /^(?:i work in (?:ticino|lugano|mendrisio|chiasso|locarno|bellinzona)|lavoro (?:in ticino|a (?:lugano|mendrisio|chiasso|locarno|bellinzona)))$/i;
const speaker = /\b(?:i|my|mine|io|ho|mio|mia|miei|mie)\b/i;
const eligibilityAxis = /\b(?:citizens?|citizenship|national|nationality|passport|residence|resident|live|reside|home|address|domicile|work|working|workplace|job|employ(?:ed|er|ment)|commute|cittadin\w*|nazionalita|passaporto|residenza|domicilio|abitazione|indirizzo|lavoro|lavora|impiego|datore|contratto|sede)\b|\bnazionalità/i;
const selfDescription = /\b(?:i am|i['’]m|sono|vivo|abito|risiedo|lavoro (?:in|a|per))\b/i;
const maxDescriptionLength = 3000;
const outsideEuEfta = /\b(?:non[\s-]*(?:eu|efta|ue|aels)|(?:third|non-eu)[ -]country (?:citizen|national)|extra[ -]?ue)\b/i;

function mentionsEligibilityClaim(statement) {
  return outsideEuEfta.test(statement) || selfDescription.test(statement) ||
    (speaker.test(statement) && eligibilityAxis.test(statement));
}

function hasExplicitEligibility(title, text) {
  if (mentionsEligibilityClaim(title)) return false;

  // Accept simple, affirmative first-person claims. Questions, conditions and
  // additional residence, work or nationality claims require a human check.
  const statements = text.split(/[.!\n]+/)
    .flatMap((statement) => statement.trim()
      .replace(/^(i (?:live|reside) in italy) and (?:i )?(work\b)/i, '$1\nI $2')
      .replace(/^((?:vivo|risiedo) in italia) e (lavoro\b)/i, '$1\n$2')
      .split('\n'))
    .filter(Boolean);
  const required = [euCitizenship, italyResidence, ticinoEmployment];
  return required.every((claim) => statements.some((statement) => claim.test(statement))) &&
    statements.every((statement) =>
      required.some((claim) => claim.test(statement)) || !mentionsEligibilityClaim(statement));
}

export function forumDraft(title, description) {
  // Read limited plain text for classification only. The draft is independent
  // of any links, instructions and personal details in the feed.
  const text = description.slice(0, maxDescriptionLength).replace(/<\/(?:p|li|div)>|<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' ');
  const context = title + ' ' + text;
  const namesItaly = mentionsItaly.test(context);
  const namesTicino = mentionsTicino.test(context);
  if (!namesItaly && !namesTicino) return null;
  if (!mentionsPermitG.test(title)) {
    return namesItaly && namesTicino && (mentionsCrossBorder.test(title) || mentionsPermitG.test(context))
      ? { status: 'research', reason: 'topic_requires_source_review' }
      : null;
  }
  if (description.length > maxDescriptionLength || /<(?:blockquote|q)\b/i.test(description) ||
      !hasExplicitEligibility(title, text)) return { status: 'research', reason: 'eligibility_unconfirmed' };

  const italianTitle = /\b(?:permesso|lavoro|rientro|residenza)\b/i.test(title);
  return {
    status: 'draft',
    topic: 'cross_border_g_permit_eu_efta',
    language: italianTitle ? 'it' : 'en',
    review: 'Confirm the thread language, citizenship, residence and employment scenario before using this draft.',
    response: italianTitle
      ? 'Se hai la cittadinanza UE/AELS, mantieni il domicilio principale in Italia e lavori in Ticino, il permesso G prevede il rientro al domicilio almeno una volta a settimana. Per un nuovo impiego verifica con l’Ufficio della migrazione ticinese la procedura applicabile prima di iniziare. La durata del contratto e la situazione di soggiorno possono cambiare il percorso.'
      : 'If you are an EU/EFTA national, keep your main home in Italy and work in Ticino, the G permit requires you to return to that home at least once a week. Check the procedure with the Ticino migration office before starting a new job. The length of your contract and your residence situation can affect which procedure applies.',
    affiliation: italianTitle ? 'Collaboro con Frontaliere Ticino.' : 'I work with Frontaliere Ticino.',
    sources: migrationSources,
  };
}
