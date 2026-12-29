/**
 * Body of the car guide (`/guida-frontaliere/trasferire-auto-svizzera/`), in
 * four languages. The guide used to publish «4–8 weeks», «CHF 2,500–5,000 in
 * total» and a «60-day re-export deadline» that no authority states.
 *
 * Read on 2026-12-29:
 *  - Swiss customs (UDSC/BAZG), use of an uncleared vehicle and household
 *    effects: forms 15.30 and 18.44 with its declaration of personal use, the
 *    six-month rule, the one-year plates
 *    deadline;
 *  - Ticino road traffic office, importing a vehicle: steps, documents and the
 *    CHF 50 / 40 / 30 fees. It publishes no waiting time for the inspection;
 *  - Ticino regulation 760.510: inspection fee and supplement for imports;
 *  - Italian highway code, art. 93-bis: foreign-plated cars driven in Italy;
 *  - Regulation (EU) 2015/2446, art. 215(3), and the Italian customs notice of
 *    2012 still linked from its travellers' page: company cars from Switzerland.
 */

type Locale = 'it' | 'en' | 'de' | 'fr';

const TI_IMPORT = 'https://www4.ti.ch/di/sc/veicoli/importare-veicolo/importazione-di-un-veicolo-dallestero';
const ART_93_BIS = 'https://aci.gov.it/codice-della-strada/art-93-bis/';
const ITALIAN_CUSTOMS = 'https://www.adm.gov.it/portale/carta-doganale-viaggiatore';
const EU_CUSTOMS_RULE = 'https://eur-lex.europa.eu/eli/reg_del/2015/2446/oj';
const UDSC: Record<Locale, string> = {
  it: 'https://www.bazg.admin.ch/it/utilizzo-veicoli-non-sdoganati-svizzera',
  en: 'https://www.bazg.admin.ch/en/use-uncleared-vehicles-switzerland-rules',
  de: 'https://www.bazg.admin.ch/de/unverzollte-fahrzeuge-nutzung-schweiz-regeln',
  fr: 'https://www.bazg.admin.ch/fr/utilisation-vehicules-non-dedouanes-suisse',
};

interface Copy {
  commuteTitle: string;
  commute: string[];
  moveTitle: string;
  steps: [string, string][];
  costTitle: string;
  costHead: [string, string];
  costs: [string, string][];
  costNote: string;
  italyTitle: string;
  italy: string[];
  sources: string;
  sourceNames: [string, string, string, string, string];
}

const COPY: Record<Locale, Copy> = {
  it: {
    commuteTitle: 'Auto con targa italiana e permesso G',
    commute: [
      'Con il permesso G mantieni la residenza in Italia e l’auto resta immatricolata in Italia. La dogana svizzera guarda a quanto la usi in Svizzera: fino a sei mesi in totale nell’arco di un anno entra ed esce senza formalità.',
      'Se la usi in Svizzera per più di sei mesi in totale nell’anno, per esempio per lavoro, l’Ufficio federale della dogana e della sicurezza dei confini (UDSC) chiede l’autorizzazione per un veicolo non sdoganato, il modulo 15.30. Si ottiene a un ufficio doganale presidiato; l’ufficio cantonale della circolazione decide poi se serve una targa svizzera. L’UDSC non spiega come si contano i rientri quotidiani dei frontalieri: chiedilo alla dogana per il tuo caso.',
    ],
    moveTitle: 'Trasferisci la residenza in Ticino: i passaggi',
    steps: [
      ['Assicurazione', 'Chiedi a una compagnia svizzera l’attestato di responsabilità civile: vale 30 giorni dall’emissione.'],
      ['Dogana', 'Dichiara l’auto al primo passaggio del confine. Puoi importarla come masserizia di trasloco, con il modulo 18.44, se prima del trasferimento l’hai usata tu all’estero per almeno sei mesi e continuerai a usarla in Svizzera; altrimenti il modulo 15.30 permette di usarla senza sdoganarla per al massimo due anni dal trasferimento. La dogana rilascia il rapporto di perizia 13.20A.'],
      ['Collaudo', 'È obbligatorio per ogni veicolo importato. Si chiede online quando hai il rapporto 13.20A, la decisione della dogana e il certificato di conformità (COC). Se l’auto è nuova o è stata immatricolata per la prima volta da meno di sei mesi quando la sdogani, oppure da sei a dodici mesi e con meno di 5000 km, serve anche l’attestato sulle emissioni di CO₂. La data dipende dai posti liberi: il Cantone non pubblica tempi di attesa.'],
      ['Targhe', 'Superato il collaudo, porta allo sportello il permesso, l’attestato di assicurazione, il rapporto 13.20A, la bolla doganale, le targhe e il libretto italiani, che vengono ritirati. Le targhe svizzere vanno chieste entro un anno dal trasferimento.'],
      ['Patente', 'Converti la patente italiana entro 12 mesi dal trasferimento della residenza.'],
    ],
    costTitle: 'Quanto costa in Ticino',
    costHead: ['Voce', 'Importo'],
    costs: [
      ['Collaudo', 'CHF 80, più un supplemento da CHF 20 a 500 per i veicoli importati'],
      ['Licenza di circolazione', 'CHF 50'],
      ['Targhe', 'CHF 40'],
      ['Prima immatricolazione', 'CHF 30'],
      ['Rapporto di perizia 13.20A', 'CHF 20'],
      ['Imposta sugli autoveicoli', '4 % del valore'],
      ['IVA all’importazione', '8,1 % del valore, comprese imposte e spese'],
      ['Dazio', 'Zero dal 1° gennaio 2024'],
    ],
    costNote: 'Imposta e IVA non sono dovute se l’auto è ammessa come masserizia di trasloco. Un totale valido per tutti non esiste: dipende dal valore dell’auto. Assicurazione, conversione della patente e radiazione in Italia si pagano a parte.',
    italyTitle: 'Auto con targa svizzera guidata in Italia',
    italy: [
      'Se abiti in Italia e guidi l’auto aziendale svizzera, la dogana la ammette senza dazio solo per il tragitto casa-lavoro e per i compiti previsti dal contratto: tieni a bordo una copia del contratto. L’Agenzia delle dogane chiede di presentare prima un’istanza all’ufficio di Como, Varese o Tirano.',
      'Il Codice della strada vuole a bordo anche un documento con data certa, firmato dall’intestatario, che dica a che titolo e per quanto tempo la usi. Quando la disponibilità supera 30 giorni nell’anno, anche non consecutivi, va registrata nell’elenco dei veicoli esteri del Pubblico registro automobilistico (REVE).',
      'Se l’auto con targa svizzera è tua e lavori in Svizzera, devi registrarla nel REVE entro 60 giorni dall’acquisto; per l’uso in Italia chiedi prima alla dogana, perché la registrazione non sostituisce le sue regole. Chi invece sposta la residenza in Italia con un’auto estera di proprietà deve immatricolarla in Italia entro tre mesi.',
    ],
    sources: 'Fonti',
    sourceNames: ['UDSC, veicoli non sdoganati', 'Sezione della circolazione del Cantone Ticino', 'Codice della strada, articolo 93-bis', 'Regolamento (UE) 2015/2446, articolo 215', 'Agenzia delle dogane e dei monopoli'],
  },
  en: {
    commuteTitle: 'Italian-plated car and G permit',
    commute: [
      'With a G permit you keep your residence in Italy and the car stays registered in Italy. Swiss customs looks at how much you use it in Switzerland: up to six months in total over a year, it can enter and leave without formalities.',
      'If you use it in Switzerland for more than six months in total over a year, for example for work, the Federal Office for Customs and Border Security (FOCBS) requires an authorisation for an uncleared vehicle, form 15.30. You get it at a staffed customs office; the cantonal road traffic office then decides whether you need a Swiss plate. FOCBS does not explain how the daily trips of cross-border workers are counted, so ask customs about your own case.',
    ],
    moveTitle: 'Moving your residence to Ticino: the steps',
    steps: [
      ['Insurance', 'Ask a Swiss insurer for the liability insurance certificate: it is valid for 30 days from issue.'],
      ['Customs', 'Declare the car the first time you cross the border. You can import it as household effects, with form 18.44, if you used it yourself abroad for at least six months before the move and will keep using it in Switzerland; otherwise form 15.30 lets you use it uncleared for up to two years after the move. Customs issues the 13.20A assessment report.'],
      ['Inspection', 'It is mandatory for every imported vehicle. You book it online once you have the 13.20A report, the customs decision and the certificate of conformity (COC). If the car is new, or was first registered less than six months before customs clearance, or six to twelve months before with under 5,000 km, you also need the CO₂ emissions attestation. The date depends on free slots: the canton publishes no waiting times.'],
      ['Plates', 'After passing the inspection, take your permit, insurance certificate, 13.20A report, customs receipt and the Italian plates and registration document to the counter; the Italian ones are withdrawn. Swiss plates must be requested within one year of the move.'],
      ['Driving licence', 'Exchange your Italian licence within 12 months of moving your residence.'],
    ],
    costTitle: 'What it costs in Ticino',
    costHead: ['Item', 'Amount'],
    costs: [
      ['Inspection', 'CHF 80, plus a supplement of CHF 20 to 500 for imported vehicles'],
      ['Registration document', 'CHF 50'],
      ['Plates', 'CHF 40'],
      ['First registration', 'CHF 30'],
      ['13.20A assessment report', 'CHF 20'],
      ['Motor vehicle tax', '4% of the value'],
      ['Import VAT', '8.1% of the value, including taxes and costs'],
      ['Customs duty', 'Zero since 1 January 2024'],
    ],
    costNote: 'The tax and VAT are not due if the car is admitted as household effects. No single total applies to everyone, because it depends on the value of the car. Insurance, the licence exchange and de-registration in Italy are paid separately.',
    italyTitle: 'Driving a Swiss-plated car in Italy',
    italy: [
      'If you live in Italy and drive a Swiss company car, customs admits it duty-free only for trips between home and work and for the duties set out in your contract: keep a copy of the contract in the car. The Italian customs agency asks you to apply first to its office in Como, Varese or Tirano.',
      'The highway code also requires a document on board with a certified date, signed by the registered keeper, stating on what basis and for how long you use it. Once the car is at your disposal for more than 30 days in a year, even non-consecutive, it must be entered in the Italian register of foreign vehicles (REVE).',
      'If you own the Swiss-plated car and work in Switzerland, you must enter it in REVE within 60 days of buying it; ask customs before using it in Italy, because the entry does not replace customs rules. Anyone who moves their residence to Italy with a foreign car they own must register it in Italy within three months.',
    ],
    sources: 'Sources',
    sourceNames: ['FOCBS, uncleared vehicles', 'Canton Ticino road traffic office (in Italian)', 'Italian highway code, article 93-bis (in Italian)', 'Regulation (EU) 2015/2446, article 215', 'Italian customs agency (in Italian)'],
  },
  de: {
    commuteTitle: 'Auto mit italienischem Kennzeichen und Ausweis G',
    commute: [
      'Mit dem Ausweis G behalten Sie Ihren Wohnsitz in Italien, und das Auto bleibt in Italien zugelassen. Der Schweizer Zoll schaut darauf, wie lange Sie es in der Schweiz benutzen: bis insgesamt sechs Monate im Jahr fährt es ohne Formalitäten ein und aus.',
      'Benutzen Sie es in der Schweiz insgesamt mehr als sechs Monate im Jahr, zum Beispiel für die Arbeit, verlangt das Bundesamt für Zoll und Grenzsicherheit (BAZG) eine Bewilligung für ein unverzolltes Fahrzeug, das Formular 15.30. Sie erhalten es bei einer besetzten Zollstelle; das kantonale Strassenverkehrsamt entscheidet dann, ob ein Schweizer Kontrollschild nötig ist. Wie die täglichen Fahrten von Grenzgängern gezählt werden, erklärt das BAZG nicht: Fragen Sie beim Zoll für Ihren Fall nach.',
    ],
    moveTitle: 'Umzug ins Tessin: die Schritte',
    steps: [
      ['Versicherung', 'Verlangen Sie bei einer Schweizer Gesellschaft den Nachweis der Haftpflichtversicherung: Er gilt 30 Tage ab Ausstellung.'],
      ['Zoll', 'Melden Sie das Auto beim ersten Grenzübertritt an. Als Übersiedlungsgut, mit dem Formular 18.44, können Sie es einführen, wenn Sie es vor dem Umzug mindestens sechs Monate im Ausland selbst benutzt haben und in der Schweiz weiter benutzen; sonst erlaubt das Formular 15.30 die unverzollte Benutzung während höchstens zwei Jahren nach dem Umzug. Der Zoll stellt den Prüfungsbericht 13.20A aus.'],
      ['Fahrzeugprüfung', 'Sie ist für jedes eingeführte Fahrzeug Pflicht. Den Termin beantragen Sie online, sobald Sie den Bericht 13.20A, den Zollentscheid und die Übereinstimmungsbescheinigung (COC) haben. Ist das Auto neu oder wurde es weniger als sechs Monate vor der Verzollung erstmals zugelassen, oder sechs bis zwölf Monate davor mit weniger als 5000 km, braucht es auch die Bescheinigung der CO₂-Emissionen. Das Datum hängt von den freien Plätzen ab: Der Kanton veröffentlicht keine Wartezeiten.'],
      ['Kontrollschilder', 'Nach bestandener Prüfung bringen Sie Ausweis, Versicherungsnachweis, Bericht 13.20A und Zollquittung an den Schalter, dazu die italienischen Schilder und Papiere, die eingezogen werden. Schweizer Schilder sind innert eines Jahres nach dem Umzug zu beantragen.'],
      ['Führerausweis', 'Tauschen Sie den italienischen Führerausweis innert 12 Monaten nach dem Wohnsitzwechsel um.'],
    ],
    costTitle: 'Was es im Tessin kostet',
    costHead: ['Posten', 'Betrag'],
    costs: [
      ['Fahrzeugprüfung', 'CHF 80, dazu ein Zuschlag von CHF 20 bis 500 für eingeführte Fahrzeuge'],
      ['Fahrzeugausweis', 'CHF 50'],
      ['Kontrollschilder', 'CHF 40'],
      ['Erste Zulassung', 'CHF 30'],
      ['Prüfungsbericht 13.20A', 'CHF 20'],
      ['Automobilsteuer', '4 % des Werts'],
      ['Einfuhrsteuer (MWST)', '8,1 % des Werts, einschliesslich Abgaben und Kosten'],
      ['Zoll', 'Null seit dem 1. Januar 2024'],
    ],
    costNote: 'Automobilsteuer und MWST entfallen, wenn das Auto als Übersiedlungsgut zugelassen ist. Eine Gesamtsumme für alle gibt es nicht, sie hängt vom Wert des Autos ab. Versicherung, Umtausch des Führerausweises und Abmeldung in Italien kommen separat dazu.',
    italyTitle: 'Mit Schweizer Kennzeichen in Italien fahren',
    italy: [
      'Wohnen Sie in Italien und fahren einen Schweizer Firmenwagen, lässt der Zoll ihn nur für den Arbeitsweg und für die im Vertrag vorgesehenen Aufgaben zollfrei zu: Führen Sie eine Kopie des Vertrags mit. Die italienische Zollagentur verlangt vorher einen Antrag beim Amt in Como, Varese oder Tirano.',
      'Die italienische Strassenverkehrsordnung verlangt ausserdem ein vom Halter unterzeichnetes Dokument mit amtlich gesichertem Datum, das den Grund und die Dauer der Benutzung nennt. Steht Ihnen das Auto mehr als 30 Tage im Jahr zur Verfügung, auch mit Unterbrüchen, muss es im italienischen Verzeichnis ausländischer Fahrzeuge (REVE) eingetragen werden.',
      'Gehört Ihnen das Auto mit Schweizer Kennzeichen und arbeiten Sie in der Schweiz, müssen Sie es innert 60 Tagen nach dem Kauf ins REVE eintragen; fragen Sie vor der Benutzung in Italien beim Zoll nach, denn der Eintrag ersetzt dessen Regeln nicht. Wer mit einem eigenen ausländischen Auto den Wohnsitz nach Italien verlegt, muss es innert drei Monaten in Italien zulassen.',
    ],
    sources: 'Quellen',
    sourceNames: ['BAZG, unverzollte Fahrzeuge', 'Strassenverkehrsamt des Kantons Tessin (italienisch)', 'Italienische Strassenverkehrsordnung, Artikel 93-bis (italienisch)', 'Verordnung (EU) 2015/2446, Artikel 215', 'Italienische Zollagentur (italienisch)'],
  },
  fr: {
    commuteTitle: 'Voiture à plaques italiennes et permis G',
    commute: [
      'Avec le permis G, vous gardez votre domicile en Italie et la voiture reste immatriculée en Italie. La douane suisse regarde combien de temps vous l’utilisez en Suisse : jusqu’à six mois au total sur une année, elle entre et sort sans formalités.',
      'Si vous l’utilisez en Suisse plus de six mois au total sur une année, par exemple pour le travail, l’Office fédéral de la douane et de la sécurité des frontières (OFDF) exige une autorisation pour véhicule non dédouané, le formulaire 15.30. Il s’obtient à un bureau de douane occupé ; le service cantonal des automobiles décide ensuite s’il faut une plaque suisse. L’OFDF n’explique pas comment se comptent les trajets quotidiens des frontaliers : posez la question à la douane pour votre cas.',
    ],
    moveTitle: 'Vous transférez votre domicile au Tessin : les étapes',
    steps: [
      ['Assurance', 'Demandez à une compagnie suisse l’attestation de responsabilité civile : elle est valable 30 jours dès son émission.'],
      ['Douane', 'Déclarez la voiture au premier passage de la frontière. Vous pouvez l’importer comme effet de déménagement, avec le formulaire 18.44, si vous l’avez utilisée vous-même à l’étranger au moins six mois avant le déménagement et continuerez à l’utiliser en Suisse ; sinon, le formulaire 15.30 permet de l’utiliser sans la dédouaner pendant deux ans au plus après le déménagement. La douane délivre le rapport d’expertise 13.20A.'],
      ['Expertise', 'Elle est obligatoire pour tout véhicule importé. Elle se demande en ligne dès que vous avez le rapport 13.20A, la décision de la douane et le certificat de conformité (COC). Si la voiture est neuve ou a été immatriculée pour la première fois moins de six mois avant le dédouanement, ou de six à douze mois avant avec moins de 5000 km, il faut aussi l’attestation des émissions de CO₂. La date dépend des places libres : le canton ne publie pas de délais d’attente.'],
      ['Plaques', 'Une fois l’expertise réussie, apportez au guichet votre permis, l’attestation d’assurance, le rapport 13.20A, la quittance de douane, ainsi que les plaques et la carte grise italiennes, qui sont retirées. Les plaques suisses se demandent dans l’année qui suit le déménagement.'],
      ['Permis de conduire', 'Échangez le permis italien dans les 12 mois qui suivent le transfert de domicile.'],
    ],
    costTitle: 'Combien cela coûte au Tessin',
    costHead: ['Poste', 'Montant'],
    costs: [
      ['Expertise', 'CHF 80, plus un supplément de CHF 20 à 500 pour les véhicules importés'],
      ['Permis de circulation', 'CHF 50'],
      ['Plaques', 'CHF 40'],
      ['Première immatriculation', 'CHF 30'],
      ['Rapport d’expertise 13.20A', 'CHF 20'],
      ['Impôt sur les véhicules', '4 % de la valeur'],
      ['TVA à l’importation', '8,1 % de la valeur, impôts et frais compris'],
      ['Droits de douane', 'Zéro depuis le 1er janvier 2024'],
    ],
    costNote: 'L’impôt et la TVA ne sont pas dus si la voiture est admise comme effet de déménagement. Il n’existe pas de total valable pour tous : il dépend de la valeur de la voiture. L’assurance, l’échange du permis et la radiation en Italie se paient à part.',
    italyTitle: 'Conduire en Italie une voiture à plaques suisses',
    italy: [
      'Si vous habitez en Italie et conduisez la voiture suisse de votre entreprise, la douane l’admet sans droits uniquement pour les trajets entre le domicile et le travail et pour les tâches prévues par le contrat : gardez une copie du contrat à bord. L’agence italienne des douanes demande de déposer d’abord une demande à son bureau de Côme, Varèse ou Tirano.',
      'Le code de la route exige aussi à bord un document à date certaine, signé par le titulaire, qui indique à quel titre et pour combien de temps vous l’utilisez. Dès que vous en disposez plus de 30 jours dans l’année, même non consécutifs, elle doit être inscrite au registre italien des véhicules étrangers (REVE).',
      'Si la voiture à plaques suisses vous appartient et que vous travaillez en Suisse, vous devez l’inscrire au REVE dans les 60 jours suivant l’achat ; avant de l’utiliser en Italie, demandez à la douane, car l’inscription ne remplace pas ses règles. Celui qui transfère son domicile en Italie avec une voiture étrangère lui appartenant doit l’immatriculer en Italie dans les trois mois.',
    ],
    sources: 'Sources',
    sourceNames: ['OFDF, véhicules non dédouanés', 'Service de la circulation du canton du Tessin (en italien)', 'Code de la route italien, article 93-bis (en italien)', 'Règlement (UE) 2015/2446, article 215', 'Agence italienne des douanes (en italien)'],
  },
};

const heading = (text: string) => `<h2 class="s-o3IET6">${text}</h2>`;
const paragraph = (text: string) => `<p class="s-F2hp6o">${text}</p>`;

export function renderCarTransferEditorial(locale: Locale): string[] {
  const c = COPY[locale];
  const links = [UDSC[locale], TI_IMPORT, ART_93_BIS, EU_CUSTOMS_RULE, ITALIAN_CUSTOMS];
  const rows = c.costs.map(([item, amount]) =>
    `<tr class="border-t"><th scope="row" class="p-2 align-top font-normal">${item}</th><td class="p-2 align-top">${amount}</td></tr>`).join('');
  return [
    heading(c.commuteTitle),
    ...c.commute.map(paragraph),
    heading(c.moveTitle),
    `<ol class="my-4 list-decimal space-y-2 pl-5">${c.steps.map(([name, text]) => `<li><strong>${name}.</strong> ${text}</li>`).join('')}</ol>`,
    heading(c.costTitle),
    `<table class="my-4 w-full text-left text-sm"><thead><tr>${c.costHead.map((label) => `<th scope="col" class="p-2">${label}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`,
    paragraph(c.costNote),
    heading(c.italyTitle),
    ...c.italy.map(paragraph),
    `<p class="s-tTvoK-">${c.sources}: ${links.map((url, i) => `<a class="s-OsohZU" href="${url}" rel="noopener">${c.sourceNames[i]}</a>`).join(', ')}</p>`,
  ];
}
