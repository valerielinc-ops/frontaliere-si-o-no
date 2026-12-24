// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fetchAllStadtZugJobs, STADT_ZUG_LISTING_URL } from '../scripts/lib/stadt-zug-job-parser.mjs';
import { pagesReader, SAMPLE_BODY } from './helpers/publicEmployerPages';

const ad = (slug: string) => `${STADT_ZUG_LISTING_URL}/${slug}`;
const item = (slug: string, title: string) => `<li><a href="${new URL(ad(slug)).pathname}" target="_self">${title}<svg></svg></a></li>`;
const listing = (...items: string[]) => `<section id="Offene-Stellen"><ul>${items.join('')}</ul></section>`;
const section = (id: string, inner: string) => `<section id="${id}"><h2>${id}</h2>${inner}</section>`;
const detail = (posting: string, procedure: string) => `<section><h1>x</h1><nav><ol><li><p>Startseite</p></li></ol></nav>
  <p>Gestalte mit uns ein erfundenes Projekt.</p></section>
  ${section('Allgemeine-Informationen', '<p><strong>Arbeitgeber: </strong>Stadt Zug<br><strong>Ort: </strong>Stadt Zug<br><strong>Pensum: </strong>80 - 100 %</p>')}
  ${section('Aufgaben', `<p>${SAMPLE_BODY}</p>`)}
  ${section('Verfahren', `<p>${procedure}</p><a href="https://link.ostendis.com/cvdropper/${posting}/DE">Für diese Stelle bewerben</a>`)}
  ${section('Kontakt', '<p>Max Muster<br>041 000 00 00<br>max.muster@stadtzug.ch</p>')}`;

describe('Stadt Zug', () => {
  it('leaves out board seats and reads place, workload and a stated deadline, without the contact block', async () => {
    const jobs = await fetchAllStadtZugJobs({
      read: pagesReader({
        [STADT_ZUG_LISTING_URL]: listing(
          item('Musterleitung', 'Musterleiter/in Werkhof'),
          item('Verwaltungsrat', 'XY-Verwaltungsratsmitglied'),
          item('inaktive-inserate/Musterbibliothek', 'Musterbibliothekar/in'),
        ),
        [ad('Musterleitung')]: detail('aaaaaaaaaaaaaaaa1111', 'Für Auskünfte steht dir Max Muster, Leiter Werkhof, gerne&nbsp;<br>zur Verfügung.'),
        [ad('inaktive-inserate/Musterbibliothek')]: detail('bbbbbbbbbbbbbbbb2222', 'Bitte reichen Sie Ihre Bewerbung bis am 15. Januar 2027 ein.'),
      }),
    });

    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      id: 'stadt-zug-aaaaaaaaaaaaaaaa1111', company: 'Stadt Zug', location: 'Zug', canton: 'ZG', pensumMin: 80, pensumMax: 100,
    });
    expect(jobs[0].description).toContain('Gestalte mit uns');
    expect(jobs[0].description).not.toMatch(/Max Muster|000 00 00|zur Verfügung|bewerben|Startseite/);
    expect(jobs[0]).not.toHaveProperty('validThrough');
    expect(jobs[0].datePosted).toBeFalsy();
    expect(jobs[1]).toMatchObject({ validThrough: '2027-01-15', url: ad('inaktive-inserate/Musterbibliothek') });
    expect(jobs.locationSources).toEqual({ ad: 2, fallback: 0 });
  });

  it('keeps a post whose title carries «Mandat» and leaves out board and commission seats', async () => {
    const jobs = await fetchAllStadtZugJobs({
      read: pagesReader({
        [STADT_ZUG_LISTING_URL]: listing(
          item('Mandat', 'Mandat Musterplanung 40 %'),
          item('Stiftung', 'Stiftungsratsmitglied'),
          item('Kommission', 'Kommissionsmandat Muster'),
        ),
        [ad('Mandat')]: detail('cccccccccccccccc3333', ''),
      }),
    });

    expect(jobs.map((job) => job.title)).toEqual(['Mandat Musterplanung 40 %']);
    expect(jobs.discoveredCount).toBe(1);
  });

  it('fails on an error, a page without its block or an item without link, so the stored jobs stay', async () => {
    const run = (page: string | number) => fetchAllStadtZugJobs({ read: pagesReader({ [STADT_ZUG_LISTING_URL]: page }) });
    await expect(run(500)).rejects.toThrow('500');
    await expect(run('<html></html>')).rejects.toThrow('without its block');
    await expect(run(listing('<li><a href="https://example.ch/x">Anderswo</a></li>'))).rejects.toThrow('0 links read from 1');
    const empty = await run(listing());
    expect(empty).toHaveLength(0);
    expect(empty.discoveredCount).toBe(0);
  });
});
