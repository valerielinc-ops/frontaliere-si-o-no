/**
 * Cantone Giura, administration only: the list «Offres d'emploi -
 * Administration» of jura.ch, one table per post. Teaching, the judiciary's
 * elected posts and apprenticeships have pages of their own and are not read.
 * The ad's contact block is left out.
 */
import {
  assertListingComplete,
  buildPublicVacancy,
  cleanText,
  collectPublicVacancies,
  isoSourceDate,
  publicEmployerMatchers,
  withPublicReader,
  writtenSourceDate,
} from './public-employer-source.mjs';
import { decodeEntities, htmlToText } from './hospital-custom-html-helpers.mjs';

export const CANTON_DU_JURA_KEY = 'canton-du-jura';
const FOLDER = 'https://www.jura.ch/fr/Autorites/Administration/DFI/SRH/Offres-d-emploi-Administration/';
export const CANTON_DU_JURA_EMPLOYER = Object.freeze({
  key: CANTON_DU_JURA_KEY,
  name: 'Canton du Jura',
  domain: 'jura.ch',
  portal: 'www.jura.ch',
  canton: 'JU',
  city: 'Delémont',
  postalCode: '2800',
  origins: ['https://www.jura.ch'],
  urlPrefixes: [FOLDER],
});

export const { isCompanyJob: isCantonDuJuraJob, isTrustedDomain } = publicEmployerMatchers(CANTON_DU_JURA_EMPLOYER);

export const CANTON_DU_JURA_LISTING_URL = `${FOLDER}Offres-d-emploi-Administration.html`;

export function parseCantonDuJuraListing(html = '') {
  if (!String(html).includes('class="jobList"')) throw new Error('canton-du-jura: listing without its job list');
  const blocks = String(html).split(/<div class="part htmltable" data-filter\b/).slice(1);
  const entries = blocks.map((block) => {
    const id = /data-href-suffix="\?ID=(\d+)"/.exec(block)?.[1];
    const title = cleanText(/<strong>\s*Poste\s*<\/strong>\s*<\/td>\s*<td>([\s\S]*?)<\/td>/.exec(block)?.[1]);
    return id && title ? { id, url: `${FOLDER}Offre.html?ID=${id}`, title } : null;
  }).filter(Boolean);
  return { rows: blocks.length, entries };
}

const row = (html, label) => cleanText(
  new RegExp(`<strong>\\s*${label}\\s*</strong>\\s*</td>\\s*<td>([\\s\\S]*?)</td>`).exec(html)?.[1],
);

/** Text of a fragment whose boxes carry markup of their own, sometimes escaped. */
const fragmentText = (html) => htmlToText(decodeEntities(html)).replace(/\n{2,}/g, '\n').trim();

export function parseCantonDuJuraDetail(html = '') {
  const intro = /<div class="content jobLine">([\s\S]*?)<\/div>/.exec(html)?.[1] || '';
  const sections = [...html.matchAll(
    /<h3 class="default-subtitle">([^<]*)<\/h3>([\s\S]*?)(?=<div class="(?:part|jobLine|content jobLine)|<script|$)/g,
  )].map(([, heading, content]) => ({ heading: cleanText(heading), text: fragmentText(content) }))
    .filter((section) => section.text);
  return {
    description: [fragmentText(intro), ...sections.map((section) => `${section.heading}\n${section.text}`)]
      .filter(Boolean).join('\n\n'),
    place: sections.find((section) => section.heading === 'Lieu de travail')?.text.split('\n')[0]?.replace(/\.$/, '') || '',
    datePosted: writtenSourceDate(row(html, 'En ligne depuis')),
    deadline: writtenSourceDate(row(html, 'Délai de postulation')),
  };
}

export function fetchAllCantonDuJuraJobs(options = {}) {
  const config = { origins: CANTON_DU_JURA_EMPLOYER.origins };
  return withPublicReader(options, config, async (read) => {
    const { rows, entries } = parseCantonDuJuraListing((await read(CANTON_DU_JURA_LISTING_URL)).body);
    // The page states no total: every table must have yielded its post.
    assertListingComplete(CANTON_DU_JURA_EMPLOYER, entries, rows);
    return collectPublicVacancies(CANTON_DU_JURA_EMPLOYER, entries, async (entry) => {
      const detail = parseCantonDuJuraDetail((await read(entry.url)).body);
      return buildPublicVacancy(CANTON_DU_JURA_EMPLOYER, {
        ...entry,
        // «… ainsi que le territoire cantonal» (police school): the post is the canton's,
        // the other names are where the training year takes place.
        listed: /territoire cantonal/i.test(detail.place) ? '' : detail.place,
        datePosted: detail.datePosted,
        validThrough: isoSourceDate(detail.deadline),
        description: detail.description,
      });
    }, options);
  });
}
