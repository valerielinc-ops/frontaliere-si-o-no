// Prime due FAQ dell'hub «nuovi frontalieri oltre 20 km»: un'unica fonte per il
// testo visibile (build-plugins/shared/salaryLandingShell.ts), per i dati
// strutturati (seo-landing.ts) e per le traduzioni (faq-translations.ts), cosi'
// il FAQPage non puo' divergere da cio' che il lettore vede.
//
// La definizione di «nuovo frontaliere» (R1) non dipende dalla data di inizio e
// non esiste oltre i 20 km: la pagina simula quel caso con la ritenuta ordinaria.

export type Over20FaqLocale = 'it' | 'en' | 'de' | 'fr';

export interface Over20FaqEntry {
  readonly q: string;
  readonly a: string;
}

export const OVER20_FAQ: Record<Over20FaqLocale, readonly [Over20FaqEntry, Over20FaqEntry]> = {
  it: [
    {
      q: 'Esistono «nuovi frontalieri» oltre 20 km?',
      a: 'Nessuno in senso stretto: la definizione di nuovo frontaliere dell\'Accordo richiede un comune dell\'elenco entro i 20 km, lavoro in Ticino, Grigioni o Vallese e rientro quotidiano, e non dipende dalla data di inizio. Chi risiede fuori da quei comuni non è frontaliere ai sensi dell\'Accordo: la pagina simula questo caso con la ritenuta ordinaria svizzera e l\'IRPEF italiana con credito.',
    },
    {
      q: 'Cosa cambia rispetto a chi vive entro 20 km?',
      a: 'Nel calcolatore, oltre 20 km la Svizzera trattiene l\'imposta alla fonte ordinaria, il 100%: tariffe A, B, C, H fino al 2026 e W, X, Y, Z dal 2027. Entro 20 km, per chi soddisfa la definizione dell\'Accordo, si legge la tariffa R, S, T o U, già all\'80% dell\'ordinaria, e l\'Italia tassa il reddito con credito per le imposte già pagate.',
    },
  ],
  en: [
    {
      q: 'Are there "new cross-border workers" over 20 km?',
      a: 'Strictly no: the agreement\'s definition of a new cross-border worker requires a municipality on the official list within 20 km, work in Ticino, Graubünden or Valais and a daily return home, and it does not depend on the start date. Someone living outside those municipalities is not a cross-border worker under the agreement: this page simulates that case with ordinary Swiss withholding and Italian IRPEF with a credit.',
    },
    {
      q: 'What changes vs living within 20 km?',
      a: 'In the calculator, over 20 km Switzerland withholds the ordinary source tax, 100%: tariffs A, B, C, H until 2026 and W, X, Y, Z from 2027. Within 20 km, for those who meet the agreement\'s definition, tariff R, S, T or U is read, already at 80% of the ordinary one, and Italy taxes the income with credit for taxes already paid.',
    },
  ],
  de: [
    {
      q: 'Gibt es «neue Grenzgänger» über 20 km?',
      a: 'Streng genommen nein: Die Definition des neuen Grenzgängers im Abkommen verlangt eine Gemeinde der offiziellen Liste innerhalb von 20 km, Arbeit im Tessin, in Graubünden oder im Wallis und tägliche Rückkehr; das Startdatum spielt dafür keine Rolle. Wer ausserhalb dieser Gemeinden wohnt, ist kein Grenzgänger im Sinne des Abkommens: Die Seite simuliert diesen Fall mit der ordentlichen Schweizer Quellensteuer und der italienischen IRPEF mit Anrechnung.',
    },
    {
      q: 'Was ändert sich gegenüber bis 20 km?',
      a: 'Im Rechner behält die Schweiz über 20 km die ordentliche Quellensteuer ein, 100 %: Tarife A, B, C, H bis 2026 und W, X, Y, Z ab 2027. Bis 20 km wird für Personen, die die Definition des Abkommens erfüllen, der Tarif R, S, T oder U abgelesen, bereits bei 80 % des ordentlichen, und Italien besteuert das Einkommen mit Anrechnung der bereits gezahlten Steuern.',
    },
  ],
  fr: [
    {
      q: 'Existe-t-il des «nouveaux frontaliers» au-delà de 20 km ?',
      a: 'Strictement non : la définition du nouveau frontalier dans l\'accord exige une commune de la liste officielle à moins de 20 km, un travail au Tessin, aux Grisons ou en Valais et un retour quotidien, sans dépendre de la date de début. Qui réside hors de ces communes n\'est pas frontalier au sens de l\'accord : cette page simule ce cas avec la retenue suisse ordinaire et l\'IRPEF italien avec crédit.',
    },
    {
      q: 'Qu\'est-ce qui change vs moins de 20 km ?',
      a: 'Dans le calculateur, au-delà de 20 km la Suisse retient l\'impôt à la source ordinaire, 100 % : barèmes A, B, C, H jusqu\'en 2026 et W, X, Y, Z dès 2027. En deçà, pour qui remplit la définition de l\'accord, on lit le barème R, S, T ou U, déjà à 80 % de l\'ordinaire, et l\'Italie impose avec crédit pour les impôts déjà payés.',
    },
  ],
};
