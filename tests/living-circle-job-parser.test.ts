import { describe, expect, it } from 'vitest';
import {
  parseLivingCircleFeed,
  buildLivingCircleLocalizedContent,
  isLivingCircleTargetRole,
  resolveLivingCircleCanton,
} from '../scripts/lib/living-circle-job-parser.mjs';
import { buildJob } from '../scripts/update-livingcircle-jobs.mjs';

const FEED = {
  dataFeedElement: [
    {
      item: {
        title: 'Assistant Gouvernante 100%',
        url: 'https://jobs.thelivingcircle.ch/jobs/63228739/Assistant-Gouvernante-100%25/',
        datePosted: '2026-03-01T10:00:00.000+01:00',
        employmentType: 'FULL_TIME',
        description:
          '<p>Für die kommende Sommersaison suchen wir dich.</p><b>WAS DICH ERWARTET</b><p>Zur Unterstützung unseres Gouvernanten Teams.</p><b>ÜBER DICH</b><ul><li>Luxushotellerie Erfahrung</li><li>Teamarbeit ist dir wichtig</li></ul><b>BENEFITS</b><p>Unterkunft und Vergünstigungen.</p>',
        hiringOrganization: { name: 'Castello del Sole' },
        jobLocation: {
          address: {
            addressLocality: 'Ascona',
            addressRegion: 'Ticino',
            addressCountry: 'Schweiz',
          },
        },
      },
    },
  ],
};

describe('living-circle-job-parser', () => {
  it('parses the Softgarden feed and extracts the Ascona role', () => {
    const roles = parseLivingCircleFeed(FEED);
    expect(roles).toHaveLength(1);
    expect(roles[0].location).toBe('Ascona');
    expect(roles[0].title).toContain('Assistant Gouvernante');
  });

  it('builds localized content with locale-specific slugs', () => {
    const role = parseLivingCircleFeed(FEED)[0];
    const localized = buildLivingCircleLocalizedContent(role);
    // Title is passed through as-is; translation happens in the locale pipeline
    expect(localized.it.title).toContain('Assistant Gouvernante');
    expect(localized.en.slug).toContain('the-living-circle');
    expect(localized.fr.description).toContain('The Living Circle recrute');
  });

  // The crawler used to drop every role outside eight Ticino municipalities.
  // On the live feed that discarded 23 of 24 vacancies (20 Zürich, 3 Bern).
  it('keeps Swiss roles from every canton the group operates in', () => {
    const roles = [
      { location: 'Ascona' },
      { location: 'Zürich' },
      { location: 'Thalwil' },
      { location: 'Grindelwald' },
    ];
    expect(roles.filter(isLivingCircleTargetRole)).toHaveLength(4);
  });

  it('drops roles outside Switzerland', () => {
    expect(isLivingCircleTargetRole({ location: 'Berlin' })).toBe(false);
    expect(isLivingCircleTargetRole({ location: '' })).toBe(false);
  });

  // With the shared predicate's default border proximity these all pass, and
  // buildJob() would stamp addressCountry 'CH' plus a Swiss canton on them.
  it('drops the Italian border belt, which the default predicate would admit', () => {
    for (const location of ['Como', 'Varese', 'Domodossola']) {
      expect(isLivingCircleTargetRole({ location })).toBe(false);
    }
    // Chiasso is Swiss and sits on the same border: it must survive.
    expect(isLivingCircleTargetRole({ location: 'Chiasso' })).toBe(true);
  });

  it('resolves the canton per vacancy, not from the HQ', () => {
    expect(resolveLivingCircleCanton({ location: 'Zürich' }, 'TI')).toBe('ZH');
    expect(resolveLivingCircleCanton({ location: 'Thalwil' }, 'TI')).toBe('ZH');
    expect(resolveLivingCircleCanton({ location: 'Grindelwald' }, 'TI')).toBe('BE');
    expect(resolveLivingCircleCanton({ location: 'Ascona' }, 'TI')).toBe('TI');
  });

  it('falls back to the HQ canton only when the location resolves to nothing', () => {
    expect(resolveLivingCircleCanton({ location: '' }, 'TI')).toBe('TI');
  });

  // Live feed item (Barkeeper, Bergwelt Grindelwald), minimised. Every <li>
  // used to be published as `- • item` (the parser wrote '• ' and the section
  // renderer prefixed '- ' again), and ÜBER UNS — not in the closed list of
  // four titles — was folded into the overview as a bullet. A title glued to
  // the previous paragraph (`</p><b>WAS DICH ERWARTET</b>`) is still a title.
  it('emits each source list item as one markdown bullet and keeps every upper-case section title', () => {
    const [role] = parseLivingCircleFeed({
      dataFeedElement: [{
        item: {
          title: 'Barkeeper 80-100% (all genders)',
          url: 'https://jobs.thelivingcircle.ch/jobs/67470292/Barkeeper-80-100%25-all-genders-/',
          description: '<b>ÜBER UNS</b>\n<p><span>The Living Circle ist die führende Hospitality-Gruppe der Schweiz.</span></p>'
            + '<b>WAS DICH ERWARTET</b><ul><li>Persönliche Betreuung und individuelle Beratung unserer Gäste</li><li>Aktiver Zusatzverkauf</li></ul>\n\n'
            + '<b>ÜBER DICH</b>\n<ul><li>Du verfügst über Berufserfahrung im Bar- oder Gastronomiebereich</li></ul>\n\n'
            + '<b>BIST DU UNSER ZUKÜNFTIGES TALENT?</b>\n<ul><li>Lebenslauf mit Foto</li></ul>',
          jobLocation: { address: { addressLocality: 'Grindelwald' } },
        },
      }],
    });
    const { de, it: itLocale } = buildLivingCircleLocalizedContent(role);
    expect(de.description).not.toContain('•');
    expect(de.description).toContain('## Über uns\n- The Living Circle ist die führende Hospitality-Gruppe der Schweiz.');
    expect(de.description).toContain('## Was dich erwartet\n- Persönliche Betreuung und individuelle Beratung unserer Gäste\n- Aktiver Zusatzverkauf');
    expect(de.description).toContain('## Über dich\n- Du verfügst über Berufserfahrung im Bar- oder Gastronomiebereich');
    expect(de.description).toContain('## BIST DU UNSER ZUKÜNFTIGES TALENT?\n- Lebenslauf mit Foto');
    expect(itLocale.description).toContain('## Chi siamo');
  });

  it('files the feed text only under the language it is written in (issue 24007)', () => {
    const role = parseLivingCircleFeed(FEED)[0];
    const german = buildJob(role);
    expect(german.sourceLang).toBe('de');
    expect(Object.keys(german.descriptionByLocale)).toEqual(['de']);
    expect(german.description).toContain('The Living Circle sucht');
    expect(Object.keys(german.slugByLocale)).toEqual(['it', 'en', 'de', 'fr']);

    const french = buildJob({
      ...role,
      title: 'Femme de chambre',
      descriptionText: 'Nous cherchons une personne pour les chambres de notre maison. Vous travaillez avec une équipe qui aime les hôtes, dans un château au milieu de la nature.',
    });
    expect(french.sourceLang).toBe('fr');
    expect(Object.keys(french.titleByLocale)).toEqual(['fr']);
    expect(french.description).toContain('The Living Circle recrute');
  });
});
