/**
 * Profession landings (AE-3) — internal-links injector.
 *
 * After {@link professionLandingsPlugin} writes the static profession
 * landings into `dist/`, this plugin walks a handful of high-intent parent
 * pages and injects a single contextual block linking only to the full pages
 * emitted in this build. Below-floor routes are bridges and are excluded.
 *
 * Idempotent: marker attribute `data-ae3-profession-links` prevents
 * duplicate injection on rebuild.
 *
 * Parent targets:
 *   - `/cerca-lavoro-ticino/`                 — IT job-board hub
 *   - `/en/find-jobs-ticino/`                 — EN hub
 *   - `/de/jobs-im-tessin/`                   — DE hub
 *   - `/fr/trouver-emploi-tessin/`            — FR hub
 *   - `/oss-svizzera-guida-frontaliere/`      — IT pillar (infermieri +
 *                                                educatori cross-link)
 *
 * The pillar page only gets the 2 healthcare/education professions; the
 * hubs get the full top-10 list.
 *
 * ───────────────────────────────────────────────────────────────────────
 * Determinism note (2026-04-28):
 *
 * Vite/Rollup runs `closeBundle` hooks IN PARALLEL via `hookParallel`.
 * Both `staticPagesPlugin` and `professionLandingsPlugin` write the same
 * hub `index.html` paths via `WriteCollector.add()`, which auto-flushes
 * in the background once the pending queue crosses 5 000 writes. Under
 * heavy CI builds the hub HTML can be (a) written by an early background
 * batch, (b) read+patched by this plugin's `waitForStable` poll, then
 * (c) overwritten by a later background batch from staticPagesPlugin —
 * silently losing every patch. Symptom in CI: `Injected … into 0/5
 * parent pages.` and 10 sitemap-professions.xml orphans.
 *
 * Fix: instead of polling mtime, await explicit signals from each
 * producer plugin (see `build-plugins/shared/buildSignals.ts`). The
 * producers resolve their signals AFTER `await collector.flush()`, so by
 * the time we patch the file content is final. We also throw a hard
 * error if any target hub remains unpatched, so any future regression
 * surfaces in the build log instead of an audit five minutes later.
 */

import fs from 'node:fs';
import np from 'node:path';
import type { Plugin } from 'vite';
import {
  PROFESSION_IDS,
  PROFESSION_LOCALES,
  PROFESSION_SLUGS,
  buildProfessionLandingPath,
  type ProfessionId,
  type ProfessionLocale,
} from './professionLandingsData';
import {
  staticPagesFlushed,
  professionLandingsFlushed,
  nursingLandingsFlushed,
  sectorPagesFlushed,
} from './shared/buildSignals';
import {
  injectBlockBeforeMainClose,
  type InjectionOutcome,
} from './shared/injectAfterMain';
import { buildNursingLandingPath } from './nursingLandingsData';
import { buildSectorHubPath } from './jobSectorLanding';
import { shouldEmitLocale } from './shared/localeEmitFilter';

/** Idempotency marker for the AE-3 profession-links block. */
const AE3_MARKER = 'data-ae3-profession-links';

interface InjectionTarget {
  readonly indexPath: string;
  readonly flatPath?: string;
  readonly locale: ProfessionLocale;
  readonly title: string;
  readonly intro: string;
  readonly professionIds: readonly ProfessionId[];
}

/**
 * Public accessor for the per-locale anchor label — reused by the
 * frontaliere pillar (#3393) so profession link text can't drift between
 * the links injector and the pillar grid (CLAUDE.md regola #6).
 */
export function getProfessionAnchorLabel(locale: ProfessionLocale, id: ProfessionId): string {
  return ANCHOR_LABELS[locale][id];
}

const ANCHOR_LABELS: Record<ProfessionLocale, Record<ProfessionId, string>> = {
  it: {
    infermiere: 'Lavoro infermiere in Ticino',
    operaio: 'Lavoro operaio in Ticino',
    impiegato: 'Lavoro impiegato in Ticino',
    ingegnere: 'Lavoro ingegnere in Ticino',
    educatore: 'Lavoro educatore in Ticino',
    autista: 'Lavoro autista in Ticino',
    muratore: 'Lavoro muratore in Ticino',
    cuoco: 'Lavoro cuoco in Ticino',
    cameriere: 'Lavoro cameriere in Ticino',
    elettricista: 'Lavoro elettricista in Ticino',
    psicologo: 'Lavoro psicologo in Ticino',
    fisioterapista: 'Lavoro fisioterapista in Ticino',
    logopedista: 'Lavoro logopedista in Ticino',
    farmacista: 'Lavoro farmacista in Ticino',
    ostetrica: 'Lavoro ostetrica in Ticino',
    'assistente-dentale': 'Lavoro assistente dentale in Ticino',
    'tecnico-radiologia': 'Lavoro tecnico di radiologia in Ticino',
    oss: 'Lavoro OSS in Ticino',
    'ottico-optometrista': 'Lavoro ottico optometrista in Ticino',
    contabile: 'Lavoro contabile in Ticino',
    'assistente-sociale': 'Lavoro assistente sociale in Ticino',
    macellaio: 'Lavoro macellaio in Ticino',
    saldatore: 'Lavoro saldatore in Ticino',
    architetto: 'Lavoro architetto in Ticino',
  },
  en: {
    infermiere: 'Nurse jobs in Ticino',
    operaio: 'Worker jobs in Ticino',
    impiegato: 'Clerk jobs in Ticino',
    ingegnere: 'Engineer jobs in Ticino',
    educatore: 'Educator jobs in Ticino',
    autista: 'Driver jobs in Ticino',
    muratore: 'Mason jobs in Ticino',
    cuoco: 'Cook jobs in Ticino',
    cameriere: 'Waiter jobs in Ticino',
    elettricista: 'Electrician jobs in Ticino',
    psicologo: 'Psychologist jobs in Ticino',
    fisioterapista: 'Physiotherapist jobs in Ticino',
    logopedista: 'Speech therapist jobs in Ticino',
    farmacista: 'Pharmacist jobs in Ticino',
    ostetrica: 'Midwife jobs in Ticino',
    'assistente-dentale': 'Dental assistant jobs in Ticino',
    'tecnico-radiologia': 'Radiographer jobs in Ticino',
    oss: 'Healthcare assistant jobs in Ticino',
    'ottico-optometrista': 'Optician-optometrist jobs in Ticino',
    contabile: 'Accountant jobs in Ticino',
    'assistente-sociale': 'Social worker jobs in Ticino',
    macellaio: 'Butcher jobs in Ticino',
    saldatore: 'Welder jobs in Ticino',
    architetto: 'Architect jobs in Ticino',
  },
  de: {
    infermiere: 'Krankenpfleger-Jobs im Tessin',
    operaio: 'Arbeiter-Jobs im Tessin',
    impiegato: 'Sachbearbeiter-Jobs im Tessin',
    ingegnere: 'Ingenieur-Jobs im Tessin',
    educatore: 'Erzieher-Jobs im Tessin',
    autista: 'Fahrer-Jobs im Tessin',
    muratore: 'Maurer-Jobs im Tessin',
    cuoco: 'Koch-Jobs im Tessin',
    cameriere: 'Kellner-Jobs im Tessin',
    elettricista: 'Elektriker-Jobs im Tessin',
    psicologo: 'Psychologen-Jobs im Tessin',
    fisioterapista: 'Physiotherapeuten-Jobs im Tessin',
    logopedista: 'Logopäden-Jobs im Tessin',
    farmacista: 'Apotheker-Jobs im Tessin',
    ostetrica: 'Hebammen-Jobs im Tessin',
    'assistente-dentale': 'Dentalassistenz-Jobs im Tessin',
    'tecnico-radiologia': 'Radiologiefach-Jobs im Tessin',
    oss: 'FaGe-Jobs im Tessin',
    'ottico-optometrista': 'Optiker-Optometristen-Jobs im Tessin',
    contabile: 'Buchhalter-Jobs im Tessin',
    'assistente-sociale': 'Sozialarbeiter-Jobs im Tessin',
    macellaio: 'Metzger-Jobs im Tessin',
    saldatore: 'Schweisser-Jobs im Tessin',
    architetto: 'Architekten-Jobs im Tessin',
  },
  fr: {
    infermiere: 'Emploi infirmier au Tessin',
    operaio: 'Emploi ouvrier au Tessin',
    impiegato: 'Emploi employé au Tessin',
    ingegnere: 'Emploi ingénieur au Tessin',
    educatore: 'Emploi éducateur au Tessin',
    autista: 'Emploi chauffeur au Tessin',
    muratore: 'Emploi maçon au Tessin',
    cuoco: 'Emploi cuisinier au Tessin',
    cameriere: 'Emploi serveur au Tessin',
    elettricista: 'Emploi électricien au Tessin',
    psicologo: 'Emploi psychologue au Tessin',
    fisioterapista: 'Emploi physiothérapeute au Tessin',
    logopedista: 'Emploi logopédiste au Tessin',
    farmacista: 'Emploi pharmacien au Tessin',
    ostetrica: 'Emploi sage-femme au Tessin',
    'assistente-dentale': 'Emploi assistant dentaire au Tessin',
    'tecnico-radiologia': 'Emploi TRM au Tessin',
    oss: 'Emploi ASSC au Tessin',
    'ottico-optometrista': 'Emploi opticien-optométriste au Tessin',
    contabile: 'Emploi comptable au Tessin',
    'assistente-sociale': 'Emploi assistant social au Tessin',
    macellaio: 'Emploi boucher au Tessin',
    saldatore: 'Emploi soudeur au Tessin',
    architetto: 'Emploi architecte au Tessin',
  },
};

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderBlock(target: InjectionTarget): string {
  const items = target.professionIds
    .map((id) => {
      const href = buildProfessionLandingPath(target.locale, id);
      const label = ANCHOR_LABELS[target.locale][id];
      return `<li class="s-au6GuP"><a class="s-z9nmhV" href="${esc(href)}">${esc(label)}</a></li>`;
    })
    .join('');
  return `<aside class="s-t3iAsJ" data-ae3-profession-links><p class="s-CwCrzh">${esc(target.title)}</p><p class="s-IZUbGV">${esc(target.intro)}</p><ul class="s-2T6Feu">${items}</ul></aside>`;
}

/**
 * Keep the link injector at the same emission boundary as the page producer.
 * A route can be syntactically canonical while still being a below-floor
 * redirect bridge in this build, so the static route table alone is not a
 * sufficient linkability check.
 */
export function emittedProfessionIdsForTarget(
  locale: ProfessionLocale,
  requestedIds: readonly ProfessionId[],
  emittedPaths: readonly string[],
): ProfessionId[] {
  const emitted = new Set(emittedPaths);
  return requestedIds.filter((id) => emitted.has(buildProfessionLandingPath(locale, id)));
}

/**
 * Pure injector — exported for unit tests.
 *
 * Inserts `block` immediately after the opening `<main …>` tag in `html`.
 * Falls back to the position just before `</main>` and then `</body>` if
 * neither exists. Returns the original string when:
 *  - the marker `data-ae3-profession-links` is already present (idempotent), OR
 *  - none of `<main>`, `</main>`, `</body>` are found (caller treats as failure).
 *
 * The third return tuple element reports `'inserted' | 'duplicate' | 'no-anchor'`
 * so the plugin can hard-fail on `'no-anchor'` and silently no-op on `'duplicate'`.
 *
 * Thin wrapper over the shared {@link injectBlockAfterMain} (the insertion logic
 * is shared with the per-canton profession-links injector — CLAUDE.md regola #6).
 */
export type { InjectionOutcome };

export function injectAe3Block(
  html: string,
  block: string,
): { html: string; outcome: InjectionOutcome } {
  return injectBlockBeforeMainClose(html, block, AE3_MARKER);
}

interface PatchResult {
  readonly target: InjectionTarget;
  readonly outcome: InjectionOutcome | 'missing-file';
}

function patchFile(target: InjectionTarget): PatchResult {
  if (!fs.existsSync(target.indexPath)) {
    return { target, outcome: 'missing-file' };
  }
  const html = fs.readFileSync(target.indexPath, 'utf-8');
  const block = renderBlock(target);
  const { html: patched, outcome } = injectAe3Block(html, block);
  if (outcome === 'inserted') {
    fs.writeFileSync(target.indexPath, patched, 'utf-8');
  }
  // Do not write the flat .html sibling — it is a redirect bridge emitted
  // by flatHtmlRedirectPlugin and must stay untouched.
  return { target, outcome };
}

function buildTargets(distDir: string, emittedPaths: readonly string[]): InjectionTarget[] {
  const hubPaths: Record<ProfessionLocale, { index: string; flat: string }> = {
    it: {
      index: np.join(distDir, 'cerca-lavoro-ticino', 'index.html'), // cathedral-allow: TI hub injection target
      flat: np.join(distDir, 'cerca-lavoro-ticino.html'),
    },
    en: {
      index: np.join(distDir, 'en', 'find-jobs-ticino', 'index.html'), // cathedral-allow: TI hub injection target
      flat: np.join(distDir, 'en', 'find-jobs-ticino.html'),
    },
    de: {
      index: np.join(distDir, 'de', 'jobs-im-tessin', 'index.html'), // cathedral-allow: TI hub injection target
      flat: np.join(distDir, 'de', 'jobs-im-tessin.html'),
    },
    fr: {
      index: np.join(distDir, 'fr', 'trouver-emploi-tessin', 'index.html'), // cathedral-allow: TI hub injection target
      flat: np.join(distDir, 'fr', 'trouver-emploi-tessin.html'),
    },
  };

  const hubTitles: Record<ProfessionLocale, { title: string; intro: string }> = {
    it: {
      title: 'Landing per professione',
      intro:
        'Scopri stipendio, CCL, permesso G, datori di lavoro e iter di riconoscimento per le 10 professioni più cercate in Ticino.',
    },
    en: {
      title: 'Landings by profession',
      intro:
        'Find salary, CCL, G-permit notes, top employers and recognition steps for the 10 most-searched roles in Ticino.',
    },
    de: {
      title: 'Landings nach Beruf',
      intro:
        'Lohn, GAV, G-Bewilligung, Top-Arbeitgeber und Anerkennungsverfahren für die 10 gefragtesten Berufe im Tessin.',
    },
    fr: {
      title: 'Landings par métier',
      intro:
        'Salaire, CCT, permis G, principaux employeurs et reconnaissance pour les 10 métiers les plus recherchés au Tessin.',
    },
  };

  const targets: InjectionTarget[] = PROFESSION_LOCALES.map((loc) => ({
    indexPath: hubPaths[loc].index,
    flatPath: hubPaths[loc].flat,
    locale: loc,
    title: hubTitles[loc].title,
    intro: hubTitles[loc].intro,
    professionIds: emittedProfessionIdsForTarget(loc, PROFESSION_IDS, emittedPaths),
  }));

  // Pillar oss-svizzera: only healthcare/education cross-link.
  // The IT canonical lives at /vita-in-ticino/oss-svizzera/ (Sprint 2 pillar).
  targets.push({
    indexPath: np.join(distDir, 'vita-in-ticino', 'oss-svizzera', 'index.html'),
    flatPath: np.join(distDir, 'vita-in-ticino', 'oss-svizzera.html'),
    locale: 'it',
    title: 'Landing correlate per professione',
    intro:
      'Approfondisci iter di riconoscimento MEBEKO/SRK, CCL EOC, stipendio medio e datori di lavoro per le figure sanitarie ed educative in Ticino.',
    professionIds: emittedProfessionIdsForTarget(
      'it',
      ['infermiere', 'educatore'],
      emittedPaths,
    ),
  });

  return targets;
}

const HEALTHCARE_PROFESSIONS: readonly ProfessionId[] = [
  'infermiere', 'oss', 'psicologo', 'fisioterapista', 'logopedista',
  'farmacista', 'ostetrica', 'assistente-dentale', 'tecnico-radiologia', 'ottico-optometrista',
];

const HEALTHCARE_LINK_LABEL: Record<ProfessionLocale, string> = {
  it: 'Offerte di lavoro nella sanità in Ticino',
  en: 'Healthcare jobs in Ticino',
  de: 'Stellen im Tessiner Gesundheitswesen',
  fr: 'Offres d’emploi dans la santé au Tessin',
};

async function injectHealthcareLinks(
  distDir: string,
  hubTargets: readonly InjectionTarget[],
  emittedPaths: readonly string[],
): Promise<void> {
  await Promise.all([nursingLandingsFlushed, sectorPagesFlushed]);
  const indexFor = (path: string) => np.join(distDir, path.slice(1), 'index.html');
  for (const locale of PROFESSION_LOCALES.filter(shouldEmitLocale)) {
    const href = buildNursingLandingPath(locale, 'healthcare-ticino');
    if (!fs.existsSync(indexFor(href))) continue;
    const targets = [
      ...hubTargets.filter((target) => target.locale === locale).map((target) => target.indexPath),
      indexFor(buildSectorHubPath(locale, 'infermieri')),
      indexFor(buildSectorHubPath(locale, 'case-anziani')),
      indexFor(buildNursingLandingPath(locale, 'nurses')),
      indexFor(buildNursingLandingPath(locale, 'oss')),
      ...emittedProfessionIdsForTarget(locale, HEALTHCARE_PROFESSIONS, emittedPaths)
        .map((id) => indexFor(buildProfessionLandingPath(locale, id))),
    ];
    const marker = 'data-healthcare-landing-link';
    const block = `<aside class="s-t3iAsJ" ${marker}><a class="s-z9nmhV" href="${esc(href)}">${esc(HEALTHCARE_LINK_LABEL[locale])}</a></aside>`;
    for (const path of targets) {
      if (!fs.existsSync(path)) continue;
      const html = fs.readFileSync(path, 'utf-8');
      const result = injectBlockBeforeMainClose(html, block, marker);
      if (result.outcome === 'inserted') fs.writeFileSync(path, result.html, 'utf-8');
    }
  }
}

export function professionLandingsLinksPlugin(rootDir: string): Plugin {
  return {
    name: 'profession-landings-links',
    apply: 'build',
    // `closeBundle` hooks run in parallel across plugins, so `enforce: 'post'`
    // alone is NOT enough to guarantee ordering against `staticPagesPlugin`
    // (which is also `enforce: 'post'`) — see the Determinism note at the top
    // of this file. We rely on the explicit signals exported by each producer.
    enforce: 'post',
    async closeBundle() {
      if (process.env.SKIP_PROFESSION_LANDINGS === '1') return;

      const distDir = np.resolve(rootDir, 'dist');
      if (!fs.existsSync(distDir)) return;

      // Mark the linter-friendly use of PROFESSION_SLUGS so imports don't drift.
      // (Anchor labels derived from ANCHOR_LABELS; slugs are built via
      // buildProfessionLandingPath which reads PROFESSION_SLUGS internally.)
      void PROFESSION_SLUGS;

      // Wait for both producers to flush before we read+patch. This replaces
      // the previous `waitForStable(t.indexPath)` mtime poll, which was
      // racing under heavy CI builds (5/5 → 0/5 silent regression).
      const [, emittedPaths] = await Promise.all([staticPagesFlushed, professionLandingsFlushed]);

      // Per-locale shard build (BUILD_LOCALE): only inject into targets whose
      // locale this shard actually emitted. Without this the injector hard-fails
      // on the other locales' pages that the write-gate legitimately skipped
      // (missing-file). No-op in the default all-locale build.
      const allTargets = buildTargets(distDir, emittedPaths);
      const targets = allTargets.filter(
        (t) => t.professionIds.length > 0 && shouldEmitLocale(t.locale),
      );

      const results = targets.map((t) => patchFile(t));
      await injectHealthcareLinks(distDir, allTargets, emittedPaths);

      const inserted = results.filter((r) => r.outcome === 'inserted').length;
      const duplicate = results.filter((r) => r.outcome === 'duplicate').length;
      const missingFile = results.filter((r) => r.outcome === 'missing-file');
      const noAnchor = results.filter((r) => r.outcome === 'no-anchor');

      console.log(
        `\x1b[36m[profession-landings-links]\x1b[0m Injected AE-3 profession-links block into ${inserted}/${targets.length} parent pages` +
          (duplicate > 0 ? ` (${duplicate} already had the marker)` : '') +
          '.',
      );

      // Hard-fail on any non-idempotent miss. A successful build MUST inject
      // the block into every target where it isn't already present — otherwise
      // the AE-3 internal-links graph collapses and 10 profession landings
      // turn into sitemap-professions.xml orphans (Semrush gate).
      const failures = [...missingFile, ...noAnchor];
      if (failures.length > 0) {
        const lines = failures.map(
          (r) =>
            ` - [${r.outcome}] ${np.relative(distDir, r.target.indexPath)}`,
        );
        throw new Error(
          `[profession-landings-links] AE-3 injection failed for ${failures.length}/${targets.length} target(s):\n${lines.join('\n')}\n\n` +
            'This breaks the AE-3 link graph and creates sitemap-professions.xml orphans. ' +
            'Diagnose: the target file did not exist after the producer signals fired (race condition), ' +
            'or the HTML had no <main>/</main>/</body> anchor. See build-plugins/shared/buildSignals.ts.',
        );
      }
    },
  };
}
