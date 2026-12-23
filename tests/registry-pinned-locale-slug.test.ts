/**
 * Tests for registryPinnedLocaleSlug — the shared "registry beats re-translated
 * title" decision used by both slug-derivation paths (hardenJobLocaleFields and
 * regenerate-slugs-by-locale.mjs).
 *
 * Root cause it guards: job slugs are derived from AI-translated titles, and AI
 * translation is non-deterministic, so a re-crawl can mint a different slug for
 * the same posting and strand the old URL. The immutable slug-registry is the
 * source of truth; this helper decides when its locked slug must win.
 *
 * Real-world case (UPD Bern, umantis 3164): a re-translated EN title produced
 * `psychology-assistant-specialized-...` while the registry holds
 * `assistant-psychologist-or-specialist-...` (the deployed, indexed URL).
 */
import { describe, expect, it } from 'vitest';
import {
  garbledPinRepairPolicy,
  registryPinnedLocaleSlug,
  sourceSlugPinContext,
  stableSlugHash,
} from '../scripts/lib/dedicated-crawler-common.mjs';

const REGISTERED = {
  canonicalSlug: 'psicologo-a-assistente-o-a-psicologo-a-specializzato-a-upd-bern',
  slugByLocale: {
    it: 'psicologo-a-assistente-o-a-psicologo-a-specializzato-a-upd-bern',
    en: 'assistant-psychologist-or-specialist-psychologist-upd-bern',
    de: 'assistenzpsychologin-assistenzpsychologe-oder-fachpsychologin-fachpsychologe-upd-bern',
    fr: 'psychologue-assistant-e-ou-psychologue-specialise-e-upd-bern',
  },
};

describe('registryPinnedLocaleSlug', () => {
  it('returns null when the job is not registered', () => {
    expect(registryPinnedLocaleSlug(null, 'en', 'de')).toBeNull();
    expect(registryPinnedLocaleSlug(undefined, 'en', 'de')).toBeNull();
  });

  it('returns null when the registry entry has no slugByLocale', () => {
    expect(registryPinnedLocaleSlug({ canonicalSlug: 'x' }, 'en', 'de')).toBeNull();
    expect(registryPinnedLocaleSlug({ slugByLocale: null }, 'en', 'de')).toBeNull();
  });

  it('returns null when the locale has no registered slug', () => {
    expect(registryPinnedLocaleSlug({ slugByLocale: { it: 'x' } }, 'en', 'de')).toBeNull();
    expect(registryPinnedLocaleSlug({ slugByLocale: { en: '' } }, 'en', 'de')).toBeNull();
  });

  it('returns the locked slug for a real non-source translation (the drift fix)', () => {
    // EN re-translation drift must lose to the registry-pinned EN slug.
    expect(registryPinnedLocaleSlug(REGISTERED, 'en', 'de')).toBe(
      'assistant-psychologist-or-specialist-psychologist-upd-bern',
    );
    expect(registryPinnedLocaleSlug(REGISTERED, 'it', 'de')).toBe(
      'psicologo-a-assistente-o-a-psicologo-a-specializzato-a-upd-bern',
    );
  });

  it('pins the source locale slug too (no source-copy guard applies to it)', () => {
    expect(registryPinnedLocaleSlug(REGISTERED, 'de', 'de')).toBe(
      'assistenzpsychologin-assistenzpsychologe-oder-fachpsychologin-fachpsychologe-upd-bern',
    );
  });

  it('returns null for a per-locale entry that just copies the source slug', () => {
    // Early entries registered before AI localization finished: every locale
    // slot is a byte copy of the source slug. Pinning those would revert a real
    // translation back to the source — worse than the drift we are fixing.
    const sourceCopy = {
      slugByLocale: {
        de: 'pflegefachperson-spital-bern',
        en: 'pflegefachperson-spital-bern',
        it: 'pflegefachperson-spital-bern',
      },
    };
    expect(registryPinnedLocaleSlug(sourceCopy, 'en', 'de')).toBeNull();
    expect(registryPinnedLocaleSlug(sourceCopy, 'it', 'de')).toBeNull();
    // The source locale itself is still pinned — it is not a "copy".
    expect(registryPinnedLocaleSlug(sourceCopy, 'de', 'de')).toBe('pflegefachperson-spital-bern');
  });

  it('pins a real translation even when no sourceLang is known', () => {
    // Without a source language we cannot detect source copies via the source
    // slot, but fully-translated entries have distinct per-locale slugs, so
    // the unknown-source duplicate rule never blocks them.
    expect(registryPinnedLocaleSlug(REGISTERED, 'en', null)).toBe(
      'assistant-psychologist-or-specialist-psychologist-upd-bern',
    );
  });

  it('refuses to pin from an all-copies entry when sourceLang is unknown (KSA full-wipe regression #3785/#3874)', () => {
    // Real poisoned entry shape: id|umantis.com|4698, registered 2026-07-09
    // with the raw DE slug frozen across every locale. With sourceLang missing
    // the old guard was disabled entirely, so every locale (and the master via
    // 'it') was re-pinned to the untranslated slug, wiping real translations
    // with no journal capture.
    const rawEverywhere = {
      canonicalSlug: 'berufswahlpraktikum-dentalassistent-dentalassistentin-23-07-2026-ksa-ch',
      slugByLocale: {
        de: 'berufswahlpraktikum-dentalassistent-dentalassistentin-23-07-2026-ksa-ch',
        it: 'berufswahlpraktikum-dentalassistent-dentalassistentin-23-07-2026-ksa-ch',
        en: 'berufswahlpraktikum-dentalassistent-dentalassistentin-23-07-2026-ksa-ch',
        fr: 'berufswahlpraktikum-dentalassistent-dentalassistentin-23-07-2026-ksa-ch',
      },
    };
    for (const locale of ['it', 'en', 'de', 'fr']) {
      expect(registryPinnedLocaleSlug(rawEverywhere, locale, null)).toBeNull();
      expect(registryPinnedLocaleSlug(rawEverywhere, locale, undefined)).toBeNull();
      expect(registryPinnedLocaleSlug(rawEverywhere, locale, '')).toBeNull();
    }
  });

  it('with unknown sourceLang, pins only the locales whose registry value is unique (confederazione en/fr revert)', () => {
    // Real entry shape id|admin.ch|e1a55ed6…: it holds a real translation,
    // en/fr/de share the raw DE slug. Pinning en/fr from it reverted live
    // translations to the raw DE slug in prod (commit aea161ce08).
    const halfCopied = {
      canonicalSlug: 'wissenschaftliche-r-collaboratore-trice-in-provenienzforschung-confederazione-svizzera-bern',
      slugByLocale: {
        de: 'wissenschaftliche-r-mitarbeiter-in-provenienzforschung-confederazione-bern',
        it: 'wissenschaftliche-r-collaboratore-trice-in-provenienzforschung-confederazione-svizzera-bern',
        en: 'wissenschaftliche-r-mitarbeiter-in-provenienzforschung-confederazione-bern',
        fr: 'wissenschaftliche-r-mitarbeiter-in-provenienzforschung-confederazione-bern',
      },
    };
    expect(registryPinnedLocaleSlug(halfCopied, 'en', null)).toBeNull();
    expect(registryPinnedLocaleSlug(halfCopied, 'fr', null)).toBeNull();
    expect(registryPinnedLocaleSlug(halfCopied, 'de', null)).toBeNull();
    // The unique (really translated) locale still pins.
    expect(registryPinnedLocaleSlug(halfCopied, 'it', null)).toBe(
      'wissenschaftliche-r-collaboratore-trice-in-provenienzforschung-confederazione-svizzera-bern',
    );
    // With the source KNOWN the classic guard still governs (unchanged behavior).
    expect(registryPinnedLocaleSlug(halfCopied, 'en', 'de')).toBeNull();
    expect(registryPinnedLocaleSlug(halfCopied, 'it', 'de')).toBe(
      'wissenschaftliche-r-collaboratore-trice-in-provenienzforschung-confederazione-svizzera-bern',
    );
    expect(registryPinnedLocaleSlug(halfCopied, 'de', 'de')).toBe(
      'wissenschaftliche-r-mitarbeiter-in-provenienzforschung-confederazione-bern',
    );
  });

  describe('garbage-pin guard (#4071)', () => {
    // Real corruption shape (KSA, umantis 122706): the registry pins a garbage
    // DE slug for nursing vacancies whose title is unrelated to it, so every
    // re-crawl re-pinned "logi-hyardfachfrau-…" over the correct slug. Note the
    // guard is PER-LOCALE and driven by titleByLocale, because
    // hardenJobLocaleFields re-detects the KSA German title's source as `it`,
    // making the corrupt `de` slot a "non-source" locale from its view.
    const GARBLED = {
      canonicalSlug: 'dipl-pflegefachfrau-pflegefachmann-ksa-ch-2',
      slugByLocale: {
        it: 'dipl-pflegefachfrau-pflegefachmann-ksa-ch-5',
        en: 'registered-nurse-nursing-professional-kantonsspital-aarau-ksa-aarau',
        fr: 'dipl-pflegefachfrau-pflegefachmann-ksa-ch-2',
        de: 'logi-hyardfachfrau-hyardfachmann-kantonsspital-aarau-ksa-aarau-2767b3',
      },
    };
    // Per-locale titles (all German here — nursing title untranslated across it/de).
    const ctx = {
      titleByLocale: {
        it: 'Dipl. Pflegefachfrau / Pflegefachmann',
        de: 'Dipl. Pflegefachfrau / Pflegefachmann',
        en: 'Registered Nurse / Nursing Professional',
        fr: 'Infirmier Diplômé / Infirmière Diplômée',
      },
      company: 'Kantonsspital Aarau (KSA)',
      location: 'Aarau',
    };

    it('refuses a pin with zero title-token overlap with BOTH its locale title and canonicalSlug', () => {
      // KSA garbage `de`: "logi-hyardfachfrau-…" shares nothing with the DE title
      // nor the canonical ("dipl-pflegefachfrau-…-ksa-ch") after ksa/aarau noise.
      // Refused whether the DE slot is treated as source (de) or non-source (it).
      expect(registryPinnedLocaleSlug(GARBLED, 'de', 'de', ctx)).toBeNull();
      expect(registryPinnedLocaleSlug(GARBLED, 'de', 'it', ctx)).toBeNull();
    });

    it('keeps a valid translated pin with zero overlap instead of authorizing a repair', () => {
      const translated = {
        canonicalSlug: 'verkauferin-coop-lugano',
        slugByLocale: {
          de: 'verkauferin-coop-lugano',
          it: 'commesso-commessa-coop-lugano',
        },
      };
      const translatedCtx = {
        titleByLocale: { de: 'Verkäuferin', it: 'Verkäuferin' },
        company: 'Coop',
        location: 'Lugano',
        sourceLang: 'de',
      };

      expect(garbledPinRepairPolicy(translated, 'it', translatedCtx)).toBe(false);
      expect(registryPinnedLocaleSlug(translated, 'it', 'de', translatedCtx)).toBe(
        'commesso-commessa-coop-lugano',
      );
    });

    it('does not treat one shared compound suffix as corruption', () => {
      const legitimateCompound = {
        canonicalSlug: 'versicherungskaufmann-ksa-aarau',
        slugByLocale: { de: 'industriekaufmann-ksa-aarau' },
      };
      const legitimateCtx = {
        titleByLocale: { de: 'Versicherungskaufmann' },
        company: 'KSA',
        location: 'Aarau',
        sourceLang: '',
      };

      expect(garbledPinRepairPolicy(legitimateCompound, 'de', legitimateCtx)).toBe(false);
      expect(registryPinnedLocaleSlug(legitimateCompound, 'de', '', legitimateCtx)).toBe(
        'industriekaufmann-ksa-aarau',
      );
    });

    it('keeps a valid parallel compound with two translated role endings', () => {
      const legitimateParallelCompound = {
        canonicalSlug: 'industriekauffrau-industriekaufmann-ksa-aarau',
        slugByLocale: {
          de: 'versicherungskauffrau-versicherungskaufmann-ksa-aarau',
        },
      };
      const legitimateParallelCtx = {
        titleByLocale: { de: 'Industriekauffrau Industriekaufmann' },
        company: 'KSA',
        location: 'Aarau',
        sourceLang: '',
      };

      expect(garbledPinRepairPolicy(legitimateParallelCompound, 'de', legitimateParallelCtx)).toBe(false);
      expect(registryPinnedLocaleSlug(legitimateParallelCompound, 'de', '', legitimateParallelCtx)).toBe(
        'versicherungskauffrau-versicherungskaufmann-ksa-aarau',
      );
    });

    it('KEEPS a valid-but-generic pin that still shares the canonical token (anti-churn, harden-registry-pin-quality-repair)', () => {
      // Real regression shape (EOC, umantis 2908): source-lang detection lands
      // on EN and overwrites the EN title to the German base ("Informatiker/in"),
      // so the pinned boilerplate slug no longer matches its (mutated) title —
      // but it still carries the job's canonical token "informatico", so it is a
      // valid indexed URL and MUST stay pinned, not churned.
      const boilerplate = 'permette-di-combinare-efficacemente-informatico-eoc-bellinzona';
      const registered = {
        canonicalSlug: 'informatico-a-eoc-bellinzona',
        slugByLocale: {
          it: 'informatico-a-eoc-bellinzona',
          en: boilerplate,
          de: 'informatiker-in-eoc-bellinzona',
          fr: 'informaticien-ne-eoc-bellinzona',
        },
      };
      const eocCtx = {
        titleByLocale: { it: 'Informatico/a', en: 'Informatiker/in', de: 'Informatiker/in', fr: 'Informaticien/ne' },
        company: 'EOC',
        location: 'Bellinzona',
      };
      expect(registryPinnedLocaleSlug(registered, 'en', 'en', eocCtx)).toBe(boilerplate);
    });

    it('KEEPS a real translation that shares tokens with its OWN locale title (never churned)', () => {
      // EN registry slug is a real English translation: it shares nurse/nursing
      // with the EN title, so it stays pinned even under the per-locale guard.
      expect(registryPinnedLocaleSlug(GARBLED, 'en', 'it', ctx)).toBe(
        'registered-nurse-nursing-professional-kantonsspital-aarau-ksa-aarau',
      );
    });

    it('does NOT refuse when the entry has no canonicalSlug (conservative — no second witness, no churn)', () => {
      const noCanonical = {
        slugByLocale: { de: 'logi-hyardfachfrau-hyardfachmann-kantonsspital-aarau-ksa-aarau' },
      };
      expect(registryPinnedLocaleSlug(noCanonical, 'de', 'de', ctx)).toBe(
        'logi-hyardfachfrau-hyardfachmann-kantonsspital-aarau-ksa-aarau',
      );
    });

    it('still pins a slug that DOES encode its locale title', () => {
      const healthy = {
        canonicalSlug: 'dipl-pflegefachfrau-pflegefachmann-ksa-ch',
        slugByLocale: { de: 'dipl-pflegefachfrau-pflegefachmann-ksa-ch' },
      };
      expect(registryPinnedLocaleSlug(healthy, 'de', 'de', ctx)).toBe(
        'dipl-pflegefachfrau-pflegefachmann-ksa-ch',
      );
    });

    it('is backward-compatible: without titleByLocale the pin is honored unconditionally', () => {
      expect(registryPinnedLocaleSlug(GARBLED, 'de', 'de')).toBe(
        'logi-hyardfachfrau-hyardfachmann-kantonsspital-aarau-ksa-aarau-2767b3',
      );
      expect(registryPinnedLocaleSlug(GARBLED, 'de', 'de', {})).toBe(
        'logi-hyardfachfrau-hyardfachmann-kantonsspital-aarau-ksa-aarau-2767b3',
      );
    });

    it('refuses when the caller opted into title validation but supplies NEITHER a title nor a canonicalSlug for this locale (#4206 item 1 — no witness is not a free pass)', () => {
      // hasTitleContext is true (ctx.titleByLocale is an object) but this
      // fixture's locale ('pt') has no key in ctx.titleByLocale AND the entry
      // carries no canonicalSlug — a caller that opted in should never fall
      // through to unconditional-honor just because both witnesses happen to
      // be absent for this one locale.
      const noWitnessAtAll = {
        slugByLocale: { pt: 'logi-hyardfachfrau-hyardfachmann-kantonsspital-aarau-ksa-aarau' },
      };
      expect(registryPinnedLocaleSlug(noWitnessAtAll, 'pt', 'de', ctx)).toBeNull();
    });

    it('does NOT refuse when canonicalSlug is present even though this locale has no title recorded (single witness — not judgeable, symmetric with the no-canonicalSlug case)', () => {
      const canonicalOnly = {
        canonicalSlug: 'dipl-pflegefachfrau-pflegefachmann-ksa-ch-2',
        slugByLocale: { pt: 'logi-hyardfachfrau-hyardfachmann-kantonsspital-aarau-ksa-aarau' },
      };
      expect(registryPinnedLocaleSlug(canonicalOnly, 'pt', 'de', ctx)).toBe(
        'logi-hyardfachfrau-hyardfachmann-kantonsspital-aarau-ksa-aarau',
      );
    });

    it('does NOT refuse when both title and canonicalSlug are present but tokenize to nothing (#4206 item 2 — short text is not evidence of garbage)', () => {
      // "IT" / "it" are real, non-empty witnesses, but slugTokenSet's 3-char
      // floor tokenizes both to an empty set — indistinguishable from "shares
      // nothing" yet not positive evidence the pin is garbled. Must default
      // to keeping the pin, same "not judgeable → no churn" principle as the
      // pinTokens-empty branch.
      const shortWitnesses = {
        canonicalSlug: 'it',
        slugByLocale: { en: 'garbled-token-value-co-loc' },
      };
      const shortCtx = { titleByLocale: { en: 'IT' }, company: 'Co', location: 'Loc' };
      expect(registryPinnedLocaleSlug(shortWitnesses, 'en', 'en', shortCtx)).toBe(
        'garbled-token-value-co-loc',
      );
    });

    it('sourceSlugPinContext extracts titleByLocale + noise fields and refuses the garbage pin end-to-end', () => {
      const job = {
        sourceLang: 'de',
        titleByLocale: ctx.titleByLocale,
        company: 'Kantonsspital Aarau (KSA)',
        addressLocality: 'Aarau',
        slugDisambiguator: '',
      };
      expect(sourceSlugPinContext(job, 'de')).toEqual({
        titleByLocale: ctx.titleByLocale,
        company: 'Kantonsspital Aarau (KSA)',
        location: 'Aarau',
        disambiguator: '',
        sourceLang: 'de',
        // The employer title feeds the truncation guard (job-title-identity.mjs).
        sourceTitle: '',
      });
      expect(registryPinnedLocaleSlug(GARBLED, 'de', 'it', sourceSlugPinContext(job, 'de'))).toBeNull();
    });
  });

  describe('a suffix that marks a collision between two postings', () => {
    const posting = { url: 'https://www.muster.example/stellen/990031', sourceLang: 'de' };
    const pinOf = (locale: string, registered: string, current: string) => registryPinnedLocaleSlug(
      { canonicalSlug: 'cuoco-muster-chur', slugByLocale: { [locale]: registered } },
      locale,
      'de',
      sourceSlugPinContext({ ...posting, slugByLocale: { [locale]: current } }, 'de'),
    );

    it('keeps the suffixed Italian slug over the plain registered one', () => {
      expect(pinOf('it', 'cuoco-muster-chur', 'cuoco-muster-chur-0846548e7a')).toBe('cuoco-muster-chur-0846548e7a');
    });

    it('keeps the pin when the registered slug carries a suffix itself', () => {
      expect(pinOf('it', 'cuoco-muster-chur-1e7069e019', 'cuoco-muster-chur-0846548e7a'))
        .toBe('cuoco-muster-chur-1e7069e019');
    });

    it('keeps the plain pin outside Italian, where the route claims decide', () => {
      const suffix = stableSlugHash(posting);
      expect(pinOf('fr', 'cuisinier-muster-coire', `cuisinier-muster-coire-${suffix}`)).toBe('cuisinier-muster-coire');
    });
  });
});
