import { describe, expect, it } from 'vitest';
import { applicationEntryControls, postingDocumentHostBound } from '../scripts/assisted-application/lib/portal/portal.mjs';

const career = 'https://www.ecam.swiss/lavora-con-noi/opportunita-dimpiego/';
const posting = 'https://www.ecam.swiss/wp-content/uploads/2026/11/2026_Concorso-Capostruttura-S.-Lucia-100_.pdf';
const healthQuestionnaire = 'https://www.ecam.swiss/wp-content/uploads/2026/03/MODRU01_Questionario-sullo-stato-di-salute.pdf';
const form = 'https://dms.ecam.swiss/DocuWare/Forms/candidatura-online?orgID=24750358-8e9c-4e5c-be1d-3d781846c471';

function careerPage(questionnaireLabel = 'Questionario sullo stato di salute', questionnaireUrl = healthQuestionnaire) {
  return {
    url: career,
    fields: [],
    buttons: [],
    links: [
      { text: 'Inviate la vostra candidatura', href: form },
      { text: 'Bando di concorso', href: posting },
      { text: questionnaireLabel, href: questionnaireUrl },
    ],
  };
}

describe('ECAM posting document host', () => {
  it('keeps the career page bound with its official health questionnaire and exposes the online application link', () => {
    const page = careerPage('• QUESTIONARIO\u00a0sullo stato di salute\u200b');
    const context = {
      applyUrl: career,
      postingUrl: posting,
      allowSingleExternalApplicationEntry: true,
      postingDocumentHost: true,
      postingDocumentHostUrl: career,
    };

    expect(page.fields).toEqual([]);
    expect(page.buttons).toEqual([]);
    expect(postingDocumentHostBound(page, { pageUrl: career, postingUrl: posting, applyUrl: career })).toBe(true);
    expect(applicationEntryControls(page, context)).toEqual([expect.objectContaining({ href: form })]);
  });

  it.each([
    ['near-match label', 'Questionario sullo stato di salute e altro', healthQuestionnaire],
    ['negated label', 'Non è un questionario sullo stato di salute', healthQuestionnaire],
    ['different file', 'Questionario sullo stato di salute', 'https://www.ecam.swiss/wp-content/uploads/2026/03/other.pdf'],
  ])('does not exempt a second PDF when it has a %s', (_case, label, href) => {
    expect(postingDocumentHostBound(careerPage(label, href), {
      pageUrl: career,
      postingUrl: posting,
      applyUrl: career,
    })).toBe(false);
  });

  it('keeps an unrelated second PDF ambiguous', () => {
    const page = careerPage();
    page.links.push({ text: 'Apri', href: 'https://www.ecam.swiss/wp-content/uploads/2026/03/other-notice.pdf' });

    expect(postingDocumentHostBound(page, { pageUrl: career, postingUrl: posting, applyUrl: career })).toBe(false);
  });
});
