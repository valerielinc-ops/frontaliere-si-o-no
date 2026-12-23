/**
 * Frasi su tasse, permessi, dogana e cassa malati che il sito non deve scrivere,
 * con il fatto corretto a cui rimandano (M1-M24).
 *
 * Vengono dalla verifica incrociata sulle fonti ufficiali del 23.12.2026: ogni
 * regola si applica a una singola frase, che la fa scattare se contiene tutte le
 * espressioni di `all` e nessuna di `none`. `azione`: `blocca` = la frase è
 * sbagliata, `leggi` = può essere giusta, va guardata. `\b` è evitato perché
 * non vede le lettere accentate.
 *
 * Il controllo che le usa (scripts/ci/check-fiscal-facts-advisory.mjs) avvisa e
 * basta: su testi nuovi le regole possono sbagliare.
 */
// all = devono esserci tutte nella stessa frase; none = se ce n'è una la frase è esclusa
const NEG = "nothing changes|nulla cambia|non cambia nulla|rien ne change|nichts ändert|(anche|pure) (dopo|nel|oltre) il 203[34]|anche dopo il 2033|(continua|valgono|vale|rest(a|ano)) .{0,30}dopo il 2033|non (passa|passano|cambia)|(after|beyond) 203[34] too|(even|also) (after|beyond) 203[34]|continues? (after|beyond|past) 203[34]|do(es)? not (switch|move|change)|auch (nach|über|im Jahr )?\\s?203[34]|(über|nach) 2033 (hinaus|weiter)|wechseln .{0,12}nicht|ändert sich .{0,40}nichts|même après 203[34]|continue après 203[34]|au-delà de 203[34]|ne (passent|changent|change)|non (scade|finisce|termina|cessa|ha una scadenza|diminuisce|si riduce|esiste)|senza (una )?(data di )?(scadenza|fine)|nessuna scadenza|does not (end|expire|automatically|decrease)|no (expiry|deadline|end date)|without an? (expiry|end)|not (an? )?(expiry|deadline)|endet nicht|läuft nicht|kein(e|en)? (Ablauf|Enddatum|Frist|Stichtag)|ohne (Ablauf|Enddatum|Befristung)|nicht automatisch|n[’']a pas de (date|limite)|ne (prend|se termine|finit|expire|diminue|cesse)|sans (date|limite|échéance)|aucune (échéance|date)|\\?$|\\?[\"»”]?$";
const Y33 = "203[34]";
const SAFE33 = "ristorn|compensazion|40 ?%|40 per cento|ai comuni|dei comuni|versament|versano|compensation|compensat|refund(s)? to (the )?municipal|municipalit|revenue[- ]sharing|tax transfer|pay(s|ments?) to Italy|Ausgleich|Rückvergüt|Rückerstattung(en)? an|Gemeinden|Steuerrückfl|compensation|rétrocession|ristourn|communes|reversement|versent|(?<!\\p{L})(IVA|MWST|TVA|VAT)(?!\\p{L})|13(a|esima|\\.|e) (AVS|AHV)|AVS-Rente|soluzione transitoria|solution transitoire|transitional solution|Übergangslösung";
const OLD = "vecchi(o)? frontalier|frontalieri (storici|«?anziani|già|di vecchia)|già frontalier|regime|transitori|transizion|esenzion|franchigi|agevolazion|protezion|frontalier|(old|existing|former|long-standing|current|previous|historic)[a-z -]{0,14}(cross|front|commut|border)|transition|exempt|allowance|tax break|cross-border|frontalier|(alte|bisherige|ehemalige|frühere|bestehende|langjährige|historische)[a-z]{0,2} (Grenzg|Frontal)|Übergang|Freibetrag|Freigrenze|Selbstbeteiligung|Befreiung|Freistellung|Grenzgäng|ancien(s|ne|nes)? (frontal|travaill|navett)|transitoire|exonération|exemption|franchise|navetteurs|frontalier";
const N75 = "(?<![0-9.,'’])7[ .,'’\\u00a0\\u202f]?500(?![0-9])(?![.,'’]\\d)|settemila ?cinquecento|seven thousand five hundred|siebentausendfünfhundert|sept mille cinq cents";
const OK75 = "n[’']existe pas de franchise|gibt keinen pauschalen|there is no general|non esiste una franchigia|non costituiscono|sono soltanto|non è una franchigia|fino al (periodo d[’']imposta )?2023|prima (del 2024|era)|(was|were|is|are) (only|no longer|just)|not a general|until (tax year )?2023|before (2024)?|nur (die|der|bis|ein)|keine allgemeine|bis (zum Steuerjahr |Ende )?2023|zuvor|jusqu[’'](en|à (l[’']année fiscale )?)2023|auparavant|ne constitu|seulement|uniquement le (plafond|seuil)|jusqu’en 2023|do not constitute|stellen keine|valevano|valeva";
export const FISCAL_FACT_RULES = [
 {id:'M1', azione:'blocca', tema:'fine del regime dei vecchi nel 2033/2034', all:[Y33, OLD], none:[SAFE33, NEG]},
 {id:'M1t', azione:'blocca', tema:'cella «2024–2033» sulla riga dei vecchi', all:["2024 ?[–—-] ?2033", "art\\. ?9|vecchi|old|existing|alte|bisherige|anciens"], none:["ristorn|compens|Ausgleich"]},
 {id:'M2', azione:'blocca', tema:'riduzione graduale, passaggio al regime dei nuovi', all:["decrescent|gradual|azzer|decadiment|si riduc|year after year|phase[sd]? out|(?<!\\p{L})ero(s|d)|declin|decreas|schrittweise|allmählich|abnehmend|Abbau|auf null|dégressi|progressivement|graduel|réduit(e)? (chaque|à zéro)|regime ordinario|ordinary regime|Standardregime|ordentliche[a-z]* Regime|régime ordinaire", "vecchi|già frontalier|old |existing|long-standing|alte|bisherige|historische|anciens|anciennes", "203[34]|esenzion|protezion|franchigi|exempt|protection|allowance|Befreiung|Schutz|Freibetrag|Freigrenze|exonération|franchise|exemption"], none:["ristorn|compens|Ausgleich|pensione? AVS|simul", NEG]},
 {id:'M3', azione:'blocca', tema:'franchigia di 7.500 per i vecchi o ancora in vigore', all:[N75, "€|eur|chf|frank|franc|franchi", "vecchi|già frontalier|prima del 17|ante 17|franchig|esenzion|esent|soglia|old |existing|former|exempt|allowance|threshold|before (17 )?July|alte|bisherige|ehemalige|vor dem 17|Freibetrag|Freigrenze|Selbstbeteiligung|Freistellung|Befreiung|Franchise|anciens|avant le 17|franchise|exonér|exempt|abattement|Altfrontalier|Vergünstigung|Erleichterung|allègement|agevolazion|benefit|10[ .,'’\\u00a0\\u202f]?000"], none:[OK75, "stipendio (di|lordo|netto)|salary of|Lohn von|salaire de|multa|Busse|amende|sequestr"]},
 {id:'M4', azione:'blocca', tema:'obbligo di passare da G a B', all:["frontalier|cross-border|commut|Grenzg|permesso G|G[- ]permit|permit G|Ausweis G|G-Bewilligung|permis G", "(?<!\\p{L})(permesso B|B[- ]permit|permit B|B-Bewilligung|Ausweis B|Bewilligung B|permis B)(?!\\p{L})", "devono|dovranno|deve |dovrà|obbligat|must|have to|will have|required|müssen|muss |verpflichtet|doivent|devront|doit |devra|obligé", "cambiare (stat|permesso)|passare|passaggio|change (their )?(status|permit)|switch|wechseln|umstellen|(?<!\\p{L})changer|passer"], none:["ucrain|ukrain|rifugiat|refugee|Flüchtling|réfugié|statut[o]? (di protezione )?S|residenza in Svizzera|trasferi(sce|sci|re)|move|moving|Wohnsitz|s[’']installe|déménag|naturali|Einbürger|legal residence|résidence légale|residenza legale|nessun(a)? (norma|obbligo)|no (rule|obligation|law)|keine|niemand|aucune|personne"]},
 {id:'M5', azione:'blocca', tema:'G esente dai contributi svizzeri', all:["permesso G|G[- ]permit|G-Bewilligung|Ausweis G|permis G|frontalier|cross-border|Grenzg", "(?<!\\p{L})(esent|esenzion|esonera|exempt|befrei|exonér)", "contribut[io] (AVS|sociali)|AVS|OASI|AHV|INPS|Sozialabgaben|cotisations"], none:["non (sono|è|vengono) esent|not exempt|nicht befreit|pas (exonér|exempt)|A1|LAMal|imposta|IRPEF|tax|steuer|impôt"]},
 {id:'M6', azione:'blocca', tema:'art. 61a LStrI riferito al permesso G', all:["(art|articolo|article|Artikel)\\.? ?61a(?!\\p{L})|(?<![\\p{L}\\d])61a (LStrI|AIG|LEI|FNIA|cpv|Abs|para|al\\.)"], none:["non riguarda|does not (apply|cover)|gilt nicht|betrifft nicht|ne concerne pas|L (e|and|und|et) B"]},
 {id:'M7', azione:'leggi', tema:'notifica entro 8 giorni al cambio di datore', all:["(entro|within|binnen|innert|innerhalb von|dans les) (8|otto|eight|acht|huit) (giorni|days|Tagen?|jours)", "datore|assunzion|employer|hire|hiring|Arbeitgeber|Anstellung|Einstellung|employeur|embauche"], none:[]},
 {id:'M8', azione:'blocca', tema:'status perso dopo 60 giorni', all:["60 (giorni|days|Tage|jours)", "status|statut|contratt|contract|Vertr[aä]g|contrat|datore|employer|Arbeitgeber|employeur", "interruzion|interrupt|Unterbr|interruption"], none:["anticip|in advance|im Voraus|à l[’']avance|residenza|residence|Wohnsitz|résidence|non (esiste|c[’']è)|there is no|kein|aucun|NASpI|pagamento|payment|erste|versement|65|A1"]},
 {id:'M9', azione:'blocca', tema:'franchigia doganale svizzera di 300 CHF', all:["(chf|fr\\.?|franchi|franken|francs) ?300(?![0-9'’.])|(?<![0-9][ .,'’]?)300 ?(chf|franchi|franken|francs)", "dogan|customs|duty|zoll|douan|(acquist|Einkäufe|achats|purchases).{0,80}(dichiar|declar|deklarier|déclar)|(dichiar|declar|deklarier|déclar).{0,80}(acquist|Einkäufe|achats|purchases)|franchigia per i beni|(?<!\\p{L})(IVA|MWST|MwSt|TVA|VAT)(?!\\p{L})"], none:["fino al 31\\.? ?(12|dicembre)|until (31 December )?2024|bis (Ende )?2024|jusqu[’']en 2024|rimborso|refund|Rückerstattung|remboursement|tax[ -]free|LAMal|KVG|premi|veicol|vehicle|Fahrzeug|véhicule|supera 150|exceeds? 150|al mese|per month|pro Monat|par mois"]},
 {id:'M10', azione:'blocca', tema:'franchigia doganale confusa con quella IRPEF', all:["(?<![0-9][ .,'’]?)(5|7|10)[ .,'’]?(000|500)", "€|eur|chf|franchi", "dogan|customs|duty[- ]free|zoll|douan"], none:["non c[’']entra|nothing to do|haben nichts|n[’']ont rien|contante|denaro|cash|Bargeld|espèces|contant|valuta|currency|liquid|Barmittel|somm[ae]|(?<!\\p{L})(sums?|amounts of|Beträgen?|Geld|money|argent)(?!\\p{L})|fatturato|turnover|umsatz|chiffre d[’']affaires|sequestr|seiz|beschlagnahm|saisi"]},
 {id:'M11', azione:'blocca', tema:'NASpI con importi o decorrenza vecchi', all:["NASpI", "1[ .,'’]?42[05]|1[ .,'’]?550|(dal|from|ab|dès le|à partir du) (4|quarto|fourth|vierten)(°|th|\\.|e)? ?(mese|month|Monat|mois)|month 4"], none:["2025"]},
 {id:'M12', azione:'blocca', tema:'premio del Cantone o regione di premio per il frontaliere', all:["frontalier|cross-border|Grenzg|LAMal choosers|Wer KVG", "premio pieno|premio (cantonale|del Ticino)|(premi[oa]?|LAMal|cassa malati).{0,80}come (un )?resident|same premium|full premium|dieselbe Prämie|volle Prämie|prime (complète|pleine)|regione (di premio|di scelta)|premium region|Prämienregion|région de primes?"], none:["non (paga|il premio)|does not pay|do not pay|nicht (die|den)|ne pa(ie|ient|ye|yent) pas"]},
 {id:'M13', azione:'blocca', tema:'franchigie opzionali, HMO, Telmed al frontaliere residente in Italia', all:["frontalier|cross-border|Grenzg", "HMO|Telmed|2[ .,'’]?500|franchigi[ae] (alta|opzional)|high deductible|hohe Franchise|franchise élevée|medico di famiglia"], none:["non (sono|è|si possono|può|ammess|disponibil)|riservat|unavailable|not available|cannot|nicht (verfügbar|möglich|wählbar|zulässig)|vorbehalten|ne sont pas|indisponib|réservé|pas (possible|accessible)|m²|abonnement|abbonamento|abonniert|subscrib|heruntergeladen|download|iscritti|scaricat|abonnés|télécharg"]},
 {id:'M14', azione:'blocca', tema:'contributo SSN del 7,5% trattenuto dal datore', all:["7[.,]5 ?%", "SSN|servizio sanitario|health service|LAMal|KVG|Gesundheit|santé"], none:["non esiste|there is no|does not exist|gibt es nicht|n[’']existe pas|LPP|BVG"]},
 {id:'M15', azione:'leggi', tema:'3a dedotto dall’imposta alla fonte senza dire le condizioni', all:["3a|terzo pilastro|3° pilastro|third pillar|pillar 3|Säule 3a|Säule-3a|3\\. Säule|pilier 3a|3e pilier|troisième pilier", "deduc|deduz|deduct|abziehbar|absetzbar|Abzug|déductib|déduction|rid(uce|urre)|risparm|saving|Ersparnis|économie", "frontalier|cross-border|Grenzg|imposta alla fonte|withholding|source tax|tax at source|Quellensteuer|impôt à la source"], none:["non (ridu|sono|è|si può|può|posson|garantisc|comport)|esclude|FAQ 5\\.3|not (automatic|reduce|guarantee|mean)|does not|cannot|nicht (automatisch|garantiert)|reduzieren .* nicht|keine|ne (réduis|garant)|pas (automatique|garanti)|exclut|dipende|depends|hängt|90 ?(%|per cento|percent|Prozent|pour cent)"]},
 {id:'M16', azione:'leggi', tema:'ristorno descritto come rimborso al lavoratore', all:["ristorn|tax rebate|Steuerrückvergüt|ristourn", "automatic|accredit|sul (tuo )?conto|credited|rimborso|refund|spetta|ricev(i|erai|e il)|gutgeschrieben|remboursement|crédité"], none:["comun[ei]|all[’']Italia|to Italy|an Italien|à l[’']Italie|landing|municipal|Gemeinden|communes|non (è|va|spetta)|not |nicht|n[’']est pas"]},
 {id:'M17', azione:'blocca', tema:'documenti da presentare entro il 2033', all:["(presentar|inviar|trasmett|submit|file |hand in|einreich|vorleg|présent|soumett|transmett)", "31[ .]?(dicembre|December|Dezember|décembre)?[ ./]?(12/)?2033|December 31, 2033|entro (il|la fine del) 2033|by (the end of )?2033|bis (Ende )?2033|d[’']ici (fin )?2033"], none:["non (c[’']è|esiste)|no deadline|keine (Frist|Unterlagen)|aucune|aucun document|alcun documento|no document|elezion|votazion"]},
 {id:'M18', azione:'leggi', tema:'secondo pilastro legato al regime transitorio', all:["secondo pilastro|2° pilastro|LPP|second pillar|BVG|2\\. Säule|zweite[rn]? Säule|deuxième pilier|2e pilier", "transitori|transitional|Übergangs|transitoire", "203[34]|preliev|withdraw|Bezug|retrait|capital"], none:["riguarda solo|only (covers|concerns|applies)|gilt nur|betrifft nur|ne concerne que"]},
 {id:'M19', azione:'blocca', tema:'franchigia a scaglioni inventata', all:["(5|3)[ .,'’]?000", "2024[–—-]2027|2028[–—-]2033"], none:[]},
 {id:'M20', azione:'blocca', tema:'Venerdì Santo festivo ufficiale in Ticino', all:["Venerdì Santo|Good Friday|Karfreitag|Vendredi[- ]saint", "Ticino|Tessin"], none:["non |not |kein|nicht|n[’']est|pas |lavorativ|working day|Arbeitstag|ouvré"]},
 {id:'M21', azione:'blocca', tema:'IVA svizzera ancora al 7,7%', all:["7[.,]7 ?(%|per cento|percent|Prozent|pour cent)", "(?<!\\p{L})(IVA|MWST|MwSt|Mehrwertsteuer|TVA|VAT)(?!\\p{L})"], none:["2023|8[.,]1|INPS|LPP|BVG"]},
 {id:'M22', azione:'leggi', tema:'tassazione ordinaria ulteriore o quasi-residente offerti al frontaliere dell’Accordo', all:["(?<!\\p{L})(TOU|TDR|NOV)(?!\\p{L})|tassazione ordinaria (ulteriore|successiva)|quasi-resident|Quasi-Ansässig|quasi-résident|subsequent ordinary (assessment|taxation)|nachträgliche ordentliche|taxation ordinaire ultérieure", "frontalier|cross-border|Grenzg"], none:["non (può|possono|possibile|si può|accedono|è (ammess|possibil))|cannot|can not|not (available|possible|allowed)|nicht (möglich|beantragen|verlangen|zulässig)|können keine|kann keine|ne (peut|peuvent)|exclu|esclus|permesso B|B permit|Ausweis B|permis B"]},
 {id:'M23', azione:'blocca', tema:'permesso G legato ai 20 km', all:["permesso G|G[- ]permit|G-Bewilligung|G-Genehmigung|Ausweis G|permis G", "20 ?km|20 chilometri|20 kilomet", "valid|gültig|gilt|valable|rilasciat|issued|erteilt|délivré|perde|lose|verlier|perd"], none:["non (dipende|conta|richiede)|hängt nicht|dépend pas|regardless|does not depend|unabhängig|indépendamment|quelle que|imposta|fiscal|tax|steuer|impôt"]},
 {id:'M24', azione:'blocca', tema:'quadro CE citato per il modello 730', all:["730", "quadro CE|CE[- ]Rahmen|EG-Rahmen|EC framework|cadre (CE|EC)|section CE|frame CE|CE (frame|section|form)|Abschnitt CE|Übersicht CE"], none:["Redditi (PF|Persone)|quadro G|non (il|nel)"]},
];
const ABBR = /(?:^|[\s(«"])(?:art|artt|cpv|par|lett|n|nr|no|cfr|ca|bzw|Abs|Art|al|ch|St|Sig|Dr|Avv|Prof|z\.B|d\.h|i\.e|e\.g|c\.d|p\.es|\d{1,2})\.$/iu;
export function splitSentences(t){
  const righe = t.replace(/\\u00a0|\\u202f|\\u2009/g,' ').split(/"\}\s*,\s*\{"q":"|","a":"|\{"q":"|"\}|\\n|\n/u);
  const out=[];
  for(const r of righe){ let acc='';
    for(const pz of r.split(/(?<=[.!?…][»"”)]?)\s+/u)){ acc=acc?acc+' '+pz:pz; if(!ABBR.test(acc)){out.push(acc.trim());acc='';} }
    if(acc.trim()) out.push(acc.trim()); }
  return out.filter(x=>/\p{L}/u.test(x));
}

/** Fatto corretto di ogni regola, da mostrare accanto alla segnalazione. */
export const FISCAL_FACT_FIX = {
  M1: 'il regime dei vecchi frontalieri non ha una data di fine; nel 2033 finiscono i versamenti dei Cantoni all’Italia',
  M1t: 'il regime dei vecchi frontalieri non ha una data di fine; nel 2033 finiscono i versamenti dei Cantoni all’Italia',
  M2: 'il regime dei vecchi frontalieri non si riduce con gli anni',
  M3: 'dal 2024 la franchigia IRPEF è di 10.000 euro; i vecchi frontalieri non ne hanno bisogno',
  M4: 'nessuna norma obbliga a passare dal permesso G al permesso B',
  M5: 'il permesso G non esenta dai contributi svizzeri',
  M6: 'l’art. 61a LStrI riguarda i permessi L e B; in Ticino il G perde validità sei mesi dopo la fine del lavoro',
  M7: 'il cambio di datore si comunica al Cantone prima di iniziare (OLCP art. 9 cpv. 3)',
  M8: 'interrompere il lavoro non fa perdere lo status di vecchio frontaliere',
  M9: 'la franchigia svizzera è di 150 franchi a persona al giorno dal 1.1.2025',
  M10: 'la franchigia doganale non c’entra con i 10.000 euro dell’IRPEF',
  M11: 'NASpI 2026: massimo 1.584,70 euro, riduzione dal sesto mese (ottavo da 55 anni)',
  M12: 'chi abita in Italia paga il premio fissato per l’Italia, non quello del Cantone',
  M13: 'chi abita in Italia ha solo la franchigia di 300 franchi, senza HMO o Telmed',
  M14: 'nessuna trattenuta svizzera del 7,5% per il servizio sanitario italiano',
  M15: 'il pilastro 3a non riduce da solo l’imposta alla fonte: in Ticino serve il ricalcolo',
  M16: 'il ristorno va ai comuni di confine, non al lavoratore',
  M17: 'nessun documento da presentare entro il 2033',
  M18: 'il secondo pilastro ha regole proprie, fuori dal regime dei vecchi frontalieri',
  M19: 'la franchigia IRPEF è di 10.000 euro, senza scaglioni',
  M20: 'il Venerdì Santo non è un festivo ufficiale in Ticino',
  M21: 'l’IVA svizzera è dell’8,1% (2,6% per gli alimenti) dal 2024',
  M22: 'i frontalieri dell’Accordo non possono chiedere la tassazione ordinaria ulteriore',
  M23: 'il permesso G non dipende dalla distanza dal confine',
  M24: 'nel 730 il credito va nel quadro G, rigo G4; il quadro CE è del modello Redditi',
};

const compiled = FISCAL_FACT_RULES.map((rule) => ({
  ...rule,
  all: rule.all.map((x) => new RegExp(x, 'iu')),
  none: rule.none.map((x) => new RegExp(x, 'iu')),
}));

/** Regole che scattano su `text`: `[{ id, azione, tema, sentence }]`. */
export function findFiscalFactIssues(text) {
  const candidates = compiled.filter((rule) => rule.all.every((x) => x.test(text)));
  if (candidates.length === 0) return [];
  const sentences = splitSentences(text);
  return candidates.flatMap((rule) => {
    const sentence = sentences.find((s) => rule.all.every((x) => x.test(s)) && !rule.none.some((x) => x.test(s)));
    return sentence ? [{ id: rule.id, azione: rule.azione, tema: rule.tema, sentence }] : [];
  });
}
