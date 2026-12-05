import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hotelcareerEmptyEmployerPageEvidence } from '../scripts/lib/hotelcareer-employer-page.mjs';

// Real Hotelcareer employer pages (fetched 2026-10-01; scripts/styles removed,
// contact data and session ids replaced): Hotel Vereina without vacancies,
// Blatter's Hotel Arosa with one.
const fixture = (name: string) => fs.readFileSync(
  new URL(`./fixtures/hotelcareer/${name}`, import.meta.url),
  'utf8',
);
const VEREINA_PAGE = fixture('hotel-vereina-52746-no-vacancy.html');
const BLATTER_PAGE = fixture('blatter-s-hotel-arosa-4340-one-vacancy.html');
const VEREINA_PATH = '/jobs/hotel-vereina-52746';
const BLATTER_PATH = '/jobs/blatter-s-hotel-arosa-4340';
const GRACE_FR_PATH = '/emploi/grace-la-margna-st-moritz-120155';
const GRACE_FR_ZERO_PAGE = `<html><head><link REL='canonical' href='https://fr.hotelcareer.ch${GRACE_FR_PATH}/'></head><body>
  <ul id='companyProfileTabBar'><li data-js-tab='jobs'>Offres</li></ul>
  <div ID='companyProfileJobsSmall'><div class='companyProfileHeading'>Offres</div><div class='companyProfileContent'>
  Nous n&#39;avons aucune offre d&apos;emploi qui corresponde &agrave; vos crit&egrave;res pour le moment. Lorsque ce sera le cas, elles seront affich&eacute;es ici.
  </div></div></body></html>`;

describe('hotelcareerEmptyEmployerPageEvidence', () => {
  it('reads the employer page empty-state statement as the source zero', () => {
    const evidence = hotelcareerEmptyEmployerPageEvidence(VEREINA_PAGE, VEREINA_PATH);
    expect(evidence).toContain('https://www.hotelcareer.ch/jobs/hotel-vereina-52746');
    expect(evidence).toContain('Dieses Unternehmen sucht aktuell nicht nach Verstärkung');
  });

  it('accepts the employer path with a trailing slash', () => {
    expect(hotelcareerEmptyEmployerPageEvidence(VEREINA_PAGE, `${VEREINA_PATH}/`)).not.toBeNull();
  });

  it('never reads a page that lists a vacancy as a zero', () => {
    expect(hotelcareerEmptyEmployerPageEvidence(BLATTER_PAGE, BLATTER_PATH)).toBeNull();
  });

  it('never reads another employer page as this employer zero', () => {
    expect(hotelcareerEmptyEmployerPageEvidence(VEREINA_PAGE, BLATTER_PATH)).toBeNull();
  });

  it('rejects the statement when a vacancy link below the employer path is on the page', () => {
    const withVacancy = VEREINA_PAGE.replace(
      '<div id="companyProfileMedia"',
      `<a href="${VEREINA_PATH}/chef-de-partie-3999999?rltr=comp">Chef de partie (m/w)</a><div id="companyProfileMedia"`,
    );
    expect(withVacancy).not.toBe(VEREINA_PAGE);
    expect(hotelcareerEmptyEmployerPageEvidence(withVacancy, VEREINA_PATH)).toBeNull();
  });

  it('rejects an unknown wording in the jobs box (no positive statement, no zero)', () => {
    const reworded = VEREINA_PAGE.replace('Dieses Unternehmen sucht aktuell nicht nach Verstärkung', 'Jobs werden geladen');
    expect(reworded).not.toBe(VEREINA_PAGE);
    expect(hotelcareerEmptyEmployerPageEvidence(reworded, VEREINA_PATH)).toBeNull();
  });

  it('rejects an anti-bot challenge and an empty body', () => {
    const challenge = '<html><head><title>Challenge Validation</title><link rel="canonical" '
      + `href="https://www.hotelcareer.ch${VEREINA_PATH}"></head><body><div id="companyProfileJobsSmall">`
      + 'Dieses Unternehmen sucht aktuell nicht nach Verstärkung</div>'
      + '<meta name="sec-cpt-if" content="provider=crypto"></body></html>';
    expect(hotelcareerEmptyEmployerPageEvidence(challenge, VEREINA_PATH)).toBeNull();
    expect(hotelcareerEmptyEmployerPageEvidence('', VEREINA_PATH)).toBeNull();
  });

  it('recognizes the French employer-profile empty state for the exact employer path', () => {
    const evidence = hotelcareerEmptyEmployerPageEvidence(GRACE_FR_ZERO_PAGE, GRACE_FR_PATH);
    expect(evidence).toContain(`https://fr.hotelcareer.ch${GRACE_FR_PATH}`);
    expect(evidence).toContain("Nous n'avons aucune offre d'emploi qui corresponde à vos critères");
  });

  it('does not accept the same French message for another employer', () => {
    expect(hotelcareerEmptyEmployerPageEvidence(GRACE_FR_ZERO_PAGE, '/emploi/another-hotel-120155')).toBeNull();
  });

  it('does not read a zero sentence outside the employer jobs box', () => {
    const outsideBox = GRACE_FR_ZERO_PAGE
      .replace(/<div ID='companyProfileJobsSmall'[\s\S]*?<\/div><\/div>/, '<div ID="companyProfileJobsSmall"><div class="companyProfileContent">Offres</div></div>')
      .replace('</body>', '<p>Nous n\'avons aucune offre d\'emploi qui corresponde à vos critères pour le moment</p></body>');
    expect(hotelcareerEmptyEmployerPageEvidence(outsideBox, GRACE_FR_PATH)).toBeNull();
  });

  it('does not trust an empty-state sentence in comments or scripts', () => {
    const sentence = /Nous n[^<]+/;
    const commented = GRACE_FR_ZERO_PAGE.replace(sentence, '<!-- $& -->');
    const scripted = GRACE_FR_ZERO_PAGE.replace(sentence, '<script>const text = "$&";</script>');
    expect(hotelcareerEmptyEmployerPageEvidence(commented, GRACE_FR_PATH)).toBeNull();
    expect(hotelcareerEmptyEmployerPageEvidence(scripted, GRACE_FR_PATH)).toBeNull();
  });

  it('rejects conflicting canonical URLs and duplicate jobs boxes', () => {
    const conflictingCanonical = GRACE_FR_ZERO_PAGE.replace(
      '</head>', '<link rel="canonical" href="https://fr.hotelcareer.ch/emploi/another-hotel-120155"></head>',
    );
    const duplicateJobsBox = GRACE_FR_ZERO_PAGE.replace(
      '</body>', '<div id="companyProfileJobsSmall">duplicate</div></body>',
    );
    expect(hotelcareerEmptyEmployerPageEvidence(conflictingCanonical, GRACE_FR_PATH)).toBeNull();
    expect(hotelcareerEmptyEmployerPageEvidence(duplicateJobsBox, GRACE_FR_PATH)).toBeNull();
  });

  it('ignores canonical-looking markup in comments and rejects a truncated jobs box', () => {
    const commentedCanonical = GRACE_FR_ZERO_PAGE.replace(
      '</head>', '<!-- <link rel="canonical" href="https://fr.hotelcareer.ch/emploi/another-hotel-120155"> --></head>',
    );
    const truncatedJobsBox = GRACE_FR_ZERO_PAGE.replace('</div></div></body>', '</div></body>');
    expect(hotelcareerEmptyEmployerPageEvidence(commentedCanonical, GRACE_FR_PATH)).not.toBeNull();
    expect(hotelcareerEmptyEmployerPageEvidence(truncatedJobsBox, GRACE_FR_PATH)).toBeNull();
  });

  it('rejects the French empty state when a vacancy link exists below the employer path', () => {
    const withVacancy = GRACE_FR_ZERO_PAGE.replace(
      '</body>', `<a href="${GRACE_FR_PATH}/receptionist-3814645">Receptionist</a></body>`,
    );
    expect(hotelcareerEmptyEmployerPageEvidence(withVacancy, GRACE_FR_PATH)).toBeNull();
  });

  it('rejects vacancy links for the same employer under the alternate locale path', () => {
    const alternatePath = GRACE_FR_PATH.replace('/emploi/', '/jobs/');
    const withVacancy = GRACE_FR_ZERO_PAGE.replace('</body>',
      `<a href="https://www.hotelcareer.com${alternatePath}/chef-123">Chef</a></body>`);
    const unrelated = withVacancy.replace(alternatePath, '/jobs/another-hotel-987');
    expect(hotelcareerEmptyEmployerPageEvidence(withVacancy, GRACE_FR_PATH)).toBeNull();
    expect(hotelcareerEmptyEmployerPageEvidence(unrelated, GRACE_FR_PATH)).not.toBeNull();
  });

  it('rejects unknown French wording instead of treating any empty-looking message as proof', () => {
    const unknown = GRACE_FR_ZERO_PAGE.replace(
      "Nous n&#39;avons aucune offre d&apos;emploi qui corresponde &agrave; vos crit&egrave;res pour le moment",
      'Les offres sont en cours de chargement',
    );
    expect(hotelcareerEmptyEmployerPageEvidence(unknown, GRACE_FR_PATH)).toBeNull();
  });
});
