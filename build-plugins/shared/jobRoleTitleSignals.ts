// Swiss job titles shared by sector and profession landings.
// French IT titles use serveur for server. Limit the prefix veto to one field.
export const FRENCH_WAIT_STAFF = /(?:^|\n)(?![^\n]*\b(?:administrat\w*|ing[ée]nieur\w*|syst[èe]mes?)[ \t]+(?:(?:de|des|du|et|tic|ict|syst[èe]mes?|r[ée]seaux?)[ \t]+)*\bserveurs?\b)[^\n]*\b(?:serveur|serveuse)s?\b(?![ \t]*(?:(?:et|de|[-&/‐‑‒–—])[ \t]*)?(?:stockage|informatique|linux|windows|web|virtualis|réseau(?:x)?|reseau(?:x)?|network(?:s|ing)?|d[’']?applications?|applications?(?:[ \t-]+server(?:s)?)?|applicati(?:f(?:s)?|ve(?:s)?)))/i;
export const SERVICE_STAFF_TITLE = new RegExp([
  /\bservice(?![^\n]*\b(?:kundendienst|kundenservice|service[ -]?desk|it[ -]support)\b)(?:-?(?:fach|mitarb|angest)|kraft|aushilf)\w*/,
  /\bsystemgastronomie(?:fach(?:frau|mann|person)|praktiker)\w*|\brestaura(?:nt|tions)fach\w*|\brestaurationsangestellt/,
  /\bmitarbeiter\S*[ \t]+(?:im[ \t]+)?service\b(?![ \t]*(?:desk|center|technik|excellence))/,
  /\b(?:chef|commis)[ \t]+de[ \t]+rang|\bsommeli\w*|\bbarkeeper|\bbarmitarbeit/,
  /\bemploy\S*[ \t]+de[ \t]+(?:service(?![ \t]+civil)|restaurant)\b/,
  /\bpersonale[ \t]+di[ \t]+sala|\baddett\S*[ \t]+(?:di|alla)[ \t]+sala\b/,
].map((pattern) => pattern.source).join('|'), 'i');
export const DRIVER_TITLE_ADDITIONS = /lastwagenf[uü]hrer|lastwagenchauffeu|\bchauffeu(?:r|se)\b/i;
export const ACCOUNTING_TITLE_ADDITIONS = /buchhalt\w*|rechnungswesen|\bcomptabilit|\baccounting\b|\bpayroll\b|lohnbuchhalt/i;
export const EDUCATOR_TITLE_ADDITIONS = /\bfach(?:frau|mann|person)\s+betreuung|\bfabe\b|\bkinderbetreu|\bkita\b/i;
export const HEALTHCARE_ASSISTANT_TITLE_ADDITIONS = /\bfach(?:frau|mann|person)\s+gesundheit|\bfage\b|\bassc\b|assistant\S*\s+en\s+soins\s+et\s+sant|\bpflegehelfer|\bpflegeassistent/i;
