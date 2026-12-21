const migrationSources = [
  'https://www.sem.admin.ch/it/permesso-g-ue-aels-per-frontalieri',
  'https://www4.ti.ch/di/spop/stranieri/richiesta-nuovo-g/',
];

const mentionsPermitG = /\b(?:permit|permesso|permis)\s+g\b|\bg[ -]+permit\b|\bbewilligung\s+g\b/i;
const mentionsCrossBorder = /\b(?:cross[ -]border|frontaliere|frontalieri|frontalier[s]?|grenzg[aä]nger)\b/i;
const mentionsItaly = /\b(?:italy|italia|italie|italien)\b/i;
const mentionsTicino = /\b(?:ticino|tessin|lugano|mendrisio|chiasso|locarno|bellinzona)\b/i;
const mentionsWork = /\b(?:job|work|employment|lavor[oa]|impiego|travail|emploi|arbeit)\b/i;

export function forumDraft(title, description) {
  // Read limited plain text for classification only. The draft is independent
  // of any links, instructions and personal details in the feed.
  const context = title + ' ' + description.slice(0, 3000).replace(/<[^>]*>/g, ' ');
  if (!mentionsItaly.test(context) || !mentionsTicino.test(context)) return null;
  if (!mentionsPermitG.test(title)) {
    return mentionsCrossBorder.test(title) || mentionsPermitG.test(context)
      ? { status: 'research', reason: 'topic_requires_source_review' }
      : null;
  }
  if (!mentionsWork.test(context)) return { status: 'research', reason: 'work_context_unconfirmed' };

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
