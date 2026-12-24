/**
 * Explicit corrections of slugs the registry pinned wrong.
 *
 * `data/slug-registry.json` is write-once: registerJobSlug never overwrites an
 * entry and every crawl pins the job back to it. So a slug that names another
 * job (a cookie banner, another vacancy's role) cannot be fixed in the job
 * data alone: the next pass restores it. An entry here is the one way to change
 * a pin. `loadSlugRegistry` applies the list on every read, so a writer that
 * still holds the old file cannot bring the wrong slug back.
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
 *  - the job keeps `from` in previousSlugsByLocale: the next merge does it from
 *    the corrected pin (captureLostSlugs), so the old URL still resolves;
 *  - check that no other record holds `from` on the same path (an active job or
 *    an expired copy): the bridge would go to it, or the build would refuse it.
 */

/**
 * @typedef {{ key: string, reason: string,
 *   locales: Partial<Record<'it'|'en'|'de'|'fr', { from: string | string[], to: string }>> }} SlugRegistryCorrection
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
]);

const LOCALE_ORDER = ['it', 'en', 'de', 'fr'];
const isWrong = (slug, slot) => Boolean(slot) && [slot.from].flat().includes(slug);

/**
 * Apply the corrections to a loaded registry, in place. Idempotent: a value that
 * is no longer `from` is not touched.
 *
 * @param {Record<string, any>} registry parsed data/slug-registry.json
 * @param {readonly SlugRegistryCorrection[]} [corrections]
 * @returns {number} slots changed (canonicalSlug counts as one)
 */
export function applySlugRegistryCorrections(registry, corrections = SLUG_REGISTRY_CORRECTIONS) {
  let changed = 0;
  for (const { key, locales } of corrections) {
    const entry = registry?.[key];
    if (!entry || typeof entry !== 'object') continue;
    const canonicalLocale = LOCALE_ORDER.find((l) => isWrong(entry.canonicalSlug, locales[l]));
    if (canonicalLocale) {
      // The canonical slug is the Italian route: take the Italian replacement when there is one.
      entry.canonicalSlug = (locales.it || locales[canonicalLocale]).to;
      changed += 1;
    }
    for (const [locale, slot] of Object.entries(locales)) {
      if (!isWrong(entry.slugByLocale?.[locale], slot)) continue;
      entry.slugByLocale[locale] = slot.to;
      changed += 1;
    }
  }
  return changed;
}
