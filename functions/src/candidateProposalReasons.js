const templates = {
  it: ['Ruolo compatibile', 'Competenze o qualifiche confermate nelle risposte', 'Competenze dalle lettere verificate', 'Lingue confermate', 'Interessi professionali dalle lettere inviate', 'Località vicina alla residenza', 'Competenze nel CV', 'Lingue richieste presenti nel CV', 'Ambiti presenti nel CV', 'Esperienza pertinente'],
  en: ['Compatible role', 'Skills or qualifications confirmed in your answers', 'Skills from verified cover letters', 'Confirmed languages', 'Professional interests from submitted letters', 'Location close to where you live', 'Skills in your CV', 'Required languages in your CV', 'Fields covered in your CV', 'Relevant experience'],
  de: ['Passende Tätigkeit', 'In deinen Antworten bestätigte Kenntnisse oder Qualifikationen', 'Kenntnisse aus geprüften Bewerbungsschreiben', 'Bestätigte Sprachkenntnisse', 'Berufliche Interessen aus versandten Bewerbungsschreiben', 'Stelle in der Nähe deines Wohnorts', 'Kenntnisse aus deinem Lebenslauf', 'Geforderte Sprachen aus deinem Lebenslauf', 'Fachgebiete aus deinem Lebenslauf', 'Einschlägige Erfahrung'],
  fr: ['Fonction compatible', 'Compétences ou qualifications confirmées dans vos réponses', 'Compétences issues de lettres vérifiées', 'Langues confirmées', 'Intérêts professionnels issus des lettres envoyées', 'Lieu proche de votre domicile', 'Compétences dans votre CV', 'Langues demandées figurant dans votre CV', 'Domaines couverts dans votre CV', 'Expérience pertinente'],
};
const keys = ['role', 'confirmedSkills', 'verifiedLetters', 'confirmedLanguages', 'letterInterests',
  'nearResidence', 'cvSkills', 'cvLanguages', 'cvFields', 'experience'];

export function formatCandidateProposalReasons(details, locale) {
  const messages = Object.hasOwn(templates, locale) ? templates[locale] : templates.it;
  return (details || []).flatMap(({ key, terms }) => {
    const label = messages[keys.indexOf(key)];
    if (!label) return [];
    return [Array.isArray(terms) && terms.length ? `${label}: ${terms.join(', ')}` : label];
  });
}
