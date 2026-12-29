/**
 * Explicit corrections of slugs the registry pinned wrong.
 *
 * `data/slug-registry.json` is write-once: registerJobSlug never overwrites an
 * entry and every crawl pins the job back to it. So a slug that names another
 * job (a cookie banner, another vacancy's role) cannot be fixed in the job
 * data alone: the next pass restores it. An entry here is the one way to change
 * a pin. This module holds only the list: applySlugRegistryCorrections in
 * dedicated-crawler-common.mjs (the module allowed to write slug fields) applies
 * it, and `loadSlugRegistry` runs it on every read, so a writer that still holds
 * the old file cannot bring the wrong slug back.
 *
 * How to add one:
 *  - only when the slug names a different job than the title does. A slug that
 *    is merely worded or translated differently stays: it is an indexed URL;
 *  - `key` is the job's fingerprintJob() and must belong to that one posting.
 *    Some hosts truncate it (`id|jobalino.ch|1` is shared by many postings):
 *    correcting such a key would move another job's URL, so fix the
 *    fingerprint first;
 *  - `from` is the exact value to replace; an entry holding anything else is
 *    left alone. List every wrong form: the registry can pin the slug without
 *    the collision suffix the job serves (`…-bussigny` for `…-bussigny-qcnbsr`)
 *    and would put that one back;
 *  - the job normally keeps `from` in previousSlugsByLocale. If it was
 *    copied from a different posting and the source posting is independently
 *    attested, use sourcePosting to remove the wrong claims on every write;
 *  - check that no other record holds `from` on the same path (an active job or
 *    an expired copy): the bridge would go to it, or the build would refuse it.
 */

import { applyAttestedSlugOwnershipCorrection } from './slug-history-journal.mjs';

/**
 * @typedef {{ key: string, reason: string,
 *   locales: Partial<Record<'it'|'en'|'de'|'fr', { from: string | string[], to: string }>>,
 *   sourcePosting?: { url: string, canton: string, restoreDenylist?: { file: string, jobId: string, reason: string } } }} SlugRegistryCorrection
 */

/** @type {readonly SlugRegistryCorrection[]} */
export const SLUG_REGISTRY_CORRECTIONS = Object.freeze([
  {
    key: 'id|fielmann.wd3.myworkdayjobs.com|r-13742-1',
    reason: 'Fielmann: un posto di ottico pubblicato come «Projektleiter»',
    locales: {
      it: {
        from: 'projektleiter-m-d-fielmann-group-sursee',
        to: 'ottico-m-f-d-fielmann-group-sursee',
      },
    },
  },
  {
    key: 'id|fielmann.wd3.myworkdayjobs.com|r-13283',
    reason: 'Fielmann: un posto di ottico pubblicato come «Projektleiter»',
    locales: {
      it: {
        from: 'projektleiter-m-d-fielmann-group-biel',
        to: 'ottico-m-f-d-fielmann-group-biel',
      },
    },
  },
  {
    key: 'id|fielmann.wd3.myworkdayjobs.com|r-10081',
    reason: 'Fielmann: un posto di ottico pubblicato come «Projektleiter»',
    locales: {
      it: {
        from: 'projektleiter-m-d-fielmann-group-basel',
        to: 'ottico-a-tutti-i-generi-fielmann-group-basel',
      },
    },
  },
  {
    key: 'id|fielmann.wd3.myworkdayjobs.com|r-10714',
    reason: 'Fielmann: un posto di ottico pubblicato come «Projektleiter»',
    locales: {
      it: {
        from: 'projektleiter-m-d-fielmann-group-thalwil',
        to: 'ottico-m-f-d-fielmann-group-thalwil',
      },
    },
  },
  {
    key: 'id|recruitingapp-122706.umantis.com|1910',
    reason: 'KSA: lo slug di un valutatore immobiliare GKB su un posto di cure (fingerprint Umantis fra tenant)',
    locales: {
      it: {
        from: 'valutatore-immobiliare-graubundner-kantonalbank-chur',
        to: 'infermieristica-professionale-in-formazione-modulo-aggiuntivo-b-o-c-kantonsspital-aarau-ksa-aarau',
      },
    },
  },
  {
    key: 'id|schindler.com|1375715533',
    reason: 'Schindler: il banner dei cookie («cookie consent manager») al posto del mestiere dell\'apprendistato',
    locales: {
      it: {
        from: 'gestore-consenso-ai-cookie-schindler-locarno',
        to: 'apprendistato-elettronico-a-afc-per-il-2027-schindler-locarno',
      },
      en: {
        from: 'cookie-consent-manager-schindler-locarno',
        to: 'electronics-technician-apprenticeship-afc-2027-schindler-locarno',
      },
      de: {
        from: 'zustimmung-des-managers-zu-cookies-schindler-locarno',
        to: 'lehrstelle-elektroniker-in-efz-2027-schindler-locarno',
      },
      fr: {
        from: 'consentement-du-gestionnaire-aux-cookies-schindler-locarno',
        to: 'afc-apprentissage-electronique-pour-2027-schindler-locarno',
      },
    },
  },
  {
    key: 'id|schindler.com|1380428233',
    reason: 'Schindler: un montatore e un tecnico delle riparazioni pubblicati come «Projektleiter»',
    locales: {
      it: {
        from: 'projektleiter-m-w-d-schindler-visp',
        to: 'montatore-trice-di-ascensori-nell-alto-vallese-m-f-d-80-100-schindler-visp',
      },
      en: {
        from: 'projektleiter-m-w-d-schindler-visp',
        to: 'elevator-fitter-in-oberwallis-m-f-d-80-100-schindler-visp',
      },
      fr: {
        from: 'projektleiter-m-w-d-schindler-visp',
        to: 'monteur-d-ascenseur-en-oberwallis-h-f-d-80-100-schindler-visp',
      },
    },
  },
  {
    key: 'id|schindler.com|1277224001',
    reason: 'Schindler: un montatore e un tecnico delle riparazioni pubblicati come «Projektleiter»',
    locales: {
      it: {
        from: 'projektleiter-m-w-d-schindler-zurich',
        to: 'tecnico-a-di-riparazioni-nella-regione-di-zurigo-m-f-d-80-100-schindler-zurich',
      },
      en: {
        from: 'projektleiter-m-w-d-schindler-zurich',
        to: 'repair-technician-in-the-zurich-region-m-f-d-80-100-schindler-zurich',
      },
      fr: {
        from: 'projektleiter-m-w-d-schindler-zurich',
        to: 'technicien-ne-de-reparation-dans-la-region-de-zurich-h-f-d-80-100-schindler-zurich',
      },
    },
  },
  {
    key: 'url|https://jobs.emilfrey.ch/logistic-driver-wie-gemacht-fuer-rentnerinnen-de-j2569.html',
    reason: 'Emil Frey: il testo di un comando («sfoglia la mappa») al posto del mestiere di autista',
    locales: {
      it: {
        from: 'sfoglia-la-mappa-emil-frey-lausanne-lugano',
        to: 'driver-logistici-emil-frey-lausanne-lugano',
      },
    },
  },
  {
    key: 'id|job-room.ch|3b970283-00b2-4c01-9869-0e37ac3ce58c',
    reason: 'Job-Room: «macchina fotografica con pianoforte» su un posto di cameriera ai piani',
    locales: {
      it: {
        from: 'macchina-fotografica-con-pianoforte-boutique-hotel-la-rocca-porto-ronco-3b970283',
        to: 'cameriera-ai-piani-boutique-hotel-la-rocca-porto-ronco-3b970283',
      },
    },
  },
  {
    key: 'id|job-room.ch|a326dbd1-3060-4b4c-9593-f9ef1ce99821',
    reason: 'Job-Room: «caratteristiche tecniche» su un posto di disponente delle pulizie',
    locales: {
      it: {
        from: 'caratteristiche-tecniche-e-tecniche-team-personnel-solutions-sa-bellinzona-a326dbd1',
        to: 'disponente-settore-pulizie-sopraceneri-e-oltre-team-personnel-solutions-sa-bellinzona-a326dbd1',
      },
    },
  },
  {
    key: 'id|job-room.ch|30040a32-e0a1-4ded-af0c-2f45473c5067',
    reason: 'Job-Room: una riga di «x» al posto del mestiere di disegnatore di carpenteria',
    locales: {
      fr: {
        from: 'od-b-b-100-3-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx-30040a32',
        to: 'dessinateur-charpente-bois-100-cdi-h-f-d-adecco-martigny-30040a32',
      },
    },
  },
  {
    key: 'id|pbl.ch|80c07f87-4e58-4f7c-af0b-a3481fb4308f',
    reason: 'PBL: un posto di medico (Oberarzt) pubblicato come «consulente» / «consultant»',
    locales: {
      it: {
        from: 'consulente-senior-m-w-d-80-100-psychiatrie-baselland-liestal',
        to: 'medico-capo-medica-capo-servizio-notturno-m-f-d-80-100-psychiatrie-baselland-liestal',
      },
      fr: {
        from: 'consultant-principal-m-m-j-80-100-psychiatrie-baselland-liestal',
        to: 'medecin-chef-medecin-chef-de-nuit-h-f-d-80-100-psychiatrie-baselland-liestal',
      },
    },
  },
  {
    key: 'id|so-h.ch|a69ae1bd-0c6d-4bde-9d59-924e4e7ca79b',
    reason: 'soH: un posto di logopedista pubblicato come «dottore di discorso»',
    locales: {
      it: {
        from: 'dottore-di-discorso-medico-di-discorso-f-m-d-solothurner-spitaler-ag-soh-olten',
        to: 'logopedista-uomo-donna-solothurner-spitaler-ag-soh-olten',
      },
    },
  },
  // Nelle due voci Schindler che seguono `it` cambia solo `canonicalSlug` (lo
  // slug italiano della voce è già giusto): senza, la sostituzione di `en`
  // scriverebbe lo slug inglese come canonico, oppure il canonico resterebbe
  // il banner.
  {
    key: 'id|schindler.com|1375687533',
    reason: 'Schindler: il banner dei cookie al posto del mestiere (il `de` è condiviso con un altro annuncio e resta)',
    locales: {
      it: {
        from: 'manager-per-cookie-einwilligungen-schindler-st-gallen',
        to: 'apprendistato-come-costruttore-di-impianti-e-apparecchiature-in-afc-con-particolare-attenzione-al-montaggio-degli',
      },
      en: {
        from: 'manager-per-cookie-einwilligungen-schindler-st-gallen',
        to: 'apprenticeship-as-a-plant-and-apparatus-engineer-efz-specializing-in-lift-installation-for-2027-schindler-st-gallen',
      },
    },
  },
  {
    key: 'id|schindler.com|1410234933',
    reason: 'Schindler: il banner dei cookie al posto del mestiere dell\'apprendistato',
    locales: {
      it: {
        from: 'manager-per-cookie-einwilligungen-schindler-basel',
        to: 'apprendistato-come-polimeccanico-a-afc-con-particolare-attenzione-al-montaggio-degli-ascensori-per-il-2027-schindler',
      },
      de: {
        from: 'manager-fur-cookie-einwilligungen-schindler-basel',
        to: 'lehrstelle-als-polymechaniker-in-efz-mit-schwerpunkt-liftmontage-fur-2027-schindler-basel',
      },
      fr: {
        from: 'gestionnaire-pour-les-consentements-de-cookies-schindler-basel',
        to: 'apprentissage-de-polymecanicien-cfc-avec-un-accent-particulier-sur-le-montage-d-ascenseurs-pour-2027-schindler-basel',
      },
    },
  },
  {
    key: 'id|jobalino.ch|1af8bea8f78facaf3dc9f46b4b3caf47',
    // The clinic served the original routes before the Michel cook first
    // appeared (3faad0b2927). Its current Italian route has the 277b89430b tail.
    reason: 'Michel: rimuove dal posto da cuoco gli slug dell’apprendistato sanitario della Privatklinik Meiringen',
    sourcePosting: {
      url: 'https://my.jobalino.ch/job/1af8bea8f78facaf3dc9f46b4b3caf47/koechin-koch-efz_1202',
      canton: 'BE',
      restoreDenylist: {
        file: 'michel-gruppe-ag.json',
        jobId: 'michel-gruppe-ag-e67bba77f50e',
        reason: 'foreign:privatklinik-meiringen',
      },
    },
    locales: {
      it: {
        from: [
          'sommer-2027-apprendistato-fachfrau-gesundheit-cfc-fachmann-gesundheit-cfc-versorgungsbereich-psychiatrie-100-privatklinik-meiringen',
          'estate-2027-apprenticeship-professional-health-efz-professional-health-efz-psychiatry-department-100-privatklinik-meiringen-277b89430b',
        ],
        to: 'cuoca-cuoco-afc-100-michel-gruppe-ag-hasliberg-hohfluh',
      },
      en: {
        from: 'summer-2027-teaching-department-health-efz-professional-health-efz-care-area-psychiatry-100-privatklinik-meiringen',
        to: 'chef-efz-100-michel-gruppe-ag-hasliberg-hohfluh',
      },
      de: {
        from: 'sommer-2027-lehrstelle-fachfrau-gesundheit-efz-fachmann-gesundheit-efz-versorgungsbereich',
        to: 'kochin-koch-efz-100-michel-gruppe-ag-hasliberg-hohfluh',
      },
      fr: {
        from: 'ete-2027-departement-d-enseignement-sante-efz-sante-professionnelle-efz-psychiatrie-de-la-zone-de-soins-100-privatklinik',
        to: 'chef-efz-100-michel-gruppe-ag-hasliberg-hohfluh',
      },
    },
  },
  {
    key: 'id|onlyfy.jobs|7fucdjp7605ic6xi6wk5yn527vbbrr9',
    reason: 'Vitrea: lo slug dell’Hotellerie è stato copiato sul posto MPA di Dussnang',
    sourcePosting: {
      url: 'https://vamed-ag-ch.onlyfy.jobs/job/7fucdjp7605ic6xi6wk5yn527vbbrr9',
      canton: 'TG',
      // No other active Vitrea posting claims these four exact slugs.
      // The historic Hotellerie archive is outside this active slice.
      restoreDenylist: {
        file: 'vitrea-gesundheit.json',
        jobId: 'vitrea-gesundheit-0496669fb737',
        reason: 'foreign:vitrea-hotellerie',
      },
    },
    locales: {
      it: {
        from: 'dipendenti-a-industria-alberghiera-40-50-vitrea-gesundheit-zihlschlacht-sitterdorf',
        to: 'assistente-medico-80-100-condivisione-possibile-vitrea-gesundheit-dussnang',
      },
      en: {
        from: 'employee-a-hotel-industry-40-50-vitrea-gesundheit-zihlschlacht-sitterdorf',
        to: 'medical-assistant-80-100-job-sharing-possible-vitrea-gesundheit-dussnang',
      },
      de: {
        from: 'mitarbeiterin-a-hotellerie-40-50-vitrea-gesundheit-zihlschlacht-sitterdorf',
        to: 'medizinische-r-praxisassistentin-80-100-jobsharing-moglich-vitrea-gesundheit-dussnang',
      },
      fr: {
        from: 'salaries-a-industrie-hoteliere-40-50-vitrea-gesundheit-zihlschlacht-sitterdorf',
        to: 'assistant-medical-80-100-part-de-travail-possible-vitrea-gesundheit-dussnang',
      },
    },
  },
]);


/** @param {string} url */
function sourcePostingKey(url) {
  if (!URL.canParse(url)) return '';
  const { hostname, pathname } = new URL(url);
  return hostname + pathname.replace(/^\/(?:it|en|de|fr)(?=\/)/, '').replace(/\/+$/, '');
}

const sourcePostingSlugRepairs = new Map(SLUG_REGISTRY_CORRECTIONS.flatMap((correction) =>
  correction.sourcePosting ? [[sourcePostingKey(correction.sourcePosting.url), correction]] : []));

/** Return the registry correction attested for this exact source posting. */
export function sourcePostingSlugCorrection(job) {
  if (!job?.url) return null;
  const correction = sourcePostingSlugRepairs.get(sourcePostingKey(job.url));
  if (!correction?.sourcePosting ||
      String(job.canton || '').toUpperCase() !== correction.sourcePosting.canton) return null;
  return correction;
}

/**
 * Repair only the attested job; never bank a different posting's slugs as
 * its aliases. Also runs after the three-way commit union, which preserves
 * previous addresses for ordinary title and location edits.
 * @param {Record<string, any>} job
 */
export function repairSourcePostingSlugOwnership(job) {
  const correction = sourcePostingSlugCorrection(job);
  return correction ? applyAttestedSlugOwnershipCorrection(job, correction) : false;
}
