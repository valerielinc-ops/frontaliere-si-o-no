import { describe, expect, it } from 'vitest';
import { decodeHtmlText } from '../packages/articles/engine/shared/htmlEntities';
import {
  jobPostingDescriptionHtmlBucket,
  jobPostingDescriptionHtmlPercent,
  jobPostingDescriptionRenderDataDigest,
  renderJobPostingDescriptionHtml,
  selectJobPostingDescription,
  usesHtmlJobPostingDescription,
} from '../build-plugins/shared/jobPostingDescriptionHtml';
import { renderJobDescriptionVariants } from '../build-plugins/shared/jobDescriptionContent';

function normalizedVisibleText(html: string): string {
  return decodeHtmlText(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/gu, ' ')
    .trim();
}

function equivalentVisibleText(html: string): string {
  return normalizedVisibleText(html).replace(/\s+([,.;!?])/gu, '$1');
}

describe('renderJobPostingDescriptionHtml', () => {
  it('keeps paragraphs, headings, and lists while removing other markup and attributes', () => {
    const html = renderJobPostingDescriptionHtml(
      '<p class="source"><strong>Mansioni</strong> e requisiti.</p>'
      + '<h3>Competenze</h3><ol><li>Prima</li><li><em>Seconda</em></li></ol>'
      + '<script>non visibile</script><img src="x" onerror="alert(1)">',
    );

    expect(html).toBe('<p>Mansioni e requisiti.</p><h3>Competenze</h3><ol><li>Prima</li><li>Seconda</li></ol>');
    expect(html).not.toMatch(/script|onerror|<img|<strong|<em|class=/i);
  });

  it('preserves the old plain description text, apart from whitespace around tags', () => {
    const variants = renderJobDescriptionVariants(
      '## Mansioni\nAssistenza e collaborazione con il team.\n\n## Requisiti\n- Italiano fluente\n- Esperienza in reparto',
      'it',
    );
    const oldPlain = normalizedVisibleText(variants.schema);
    const html = renderJobPostingDescriptionHtml(variants.schema);

    expect(normalizedVisibleText(html)).toBe(oldPlain);
    expect(html).toContain('<h2>Mansioni</h2>');
    expect(html).toContain('<ul><li>Italiano fluente</li><li>Esperienza in reparto</li></ul>');
  });

  it('keeps word boundaries when inline formatting tags are removed', () => {
    const variants = renderJobDescriptionVariants('<p>web<strong>developer</strong></p>', 'en');
    const html = renderJobPostingDescriptionHtml(variants.schema);

    expect(normalizedVisibleText(html)).toBe(normalizedVisibleText(variants.schema));
  });

  it('preserves visible anchor content when sanitizing an already-rendered source', () => {
    const variants = renderJobDescriptionVariants(
      '<p>Per candidarsi, <a href="https://example.invalid/apply">clicca qui</a>.</p>',
      'it',
    );
    const html = renderJobPostingDescriptionHtml(variants.schema);

    expect(equivalentVisibleText(html)).toBe(equivalentVisibleText(variants.schema));
  });

  it('cuts on a sentence boundary at the visible-text limit without splitting an emoji or a list', () => {
    const firstSentence = `${'x'.repeat(4_997)}🙂.`;
    const html = renderJobPostingDescriptionHtml(
      `<ul><li>${firstSentence}</li><li>Questa voce deve restare fuori dal taglio.</li></ul>`,
    );

    expect(html).toBe(`<ul><li>${firstSentence}</li></ul>`);
    expect(normalizedVisibleText(html).endsWith('.')).toBe(true);
    expect(Array.from(normalizedVisibleText(html)).length).toBeLessThanOrEqual(5_000);
    expect(html).not.toContain('Questa voce deve restare fuori');
    expect(html).toContain('🙂');
  });

  it('keeps the fallback marker inside the budget and closes every open tag', () => {
    const longWord = `${'a'.repeat(4_997)}🙂${'b'.repeat(300)}`;
    const html = renderJobPostingDescriptionHtml(`<ul><li><p>${longWord}`);
    const text = normalizedVisibleText(html);

    expect(text.endsWith('…')).toBe(true);
    expect(Array.from(text).length).toBe(5_000);
    expect(text).toContain('🙂');
    expect(html).toMatch(/<ul><li><p>[\s\S]*…<\/p><\/li><\/ul>$/);
  });
});

describe('JobPosting description HTML rollout', () => {
  it.each([
    [{}, 0],
    [{ JOB_POSTING_DESCRIPTION_HTML_PERCENT: '0' }, 0],
    [{ JOB_POSTING_DESCRIPTION_HTML_PERCENT: '50' }, 50],
    [{ JOB_POSTING_DESCRIPTION_HTML_PERCENT: '100' }, 100],
    [{ JOB_POSTING_DESCRIPTION_HTML_PERCENT: '80' }, 0],
    [{ JOB_POSTING_DESCRIPTION_HTML_PERCENT: 'true' }, 0],
  ])('parses %j as an approved rollout value', (env, expected) => {
    expect(jobPostingDescriptionHtmlPercent(env)).toBe(expected);
  });
  it('assigns the same stable job-ID cohort in all four locales', () => {
    const jobId = 'v16-fixture-job-37';
    const bucket = jobPostingDescriptionHtmlBucket(jobId);
    expect(bucket).not.toBeNull();
    expect(['it', 'de', 'fr', 'en'].map(() => usesHtmlJobPostingDescription(jobId, 50)))
      .toEqual(Array.from({ length: 4 }, () => (bucket ?? 100) < 50));
    expect(usesHtmlJobPostingDescription(jobId, 100)).toBe(true);
    expect(usesHtmlJobPostingDescription(jobId, 0)).toBe(false);
    expect(usesHtmlJobPostingDescription('', 50)).toBe(false);
  });

  it('changes only cache keys whose effective output changes across rollout and rollback', () => {
    const ids = Array.from({ length: 200 }, (_, index) => `v16-cache-fixture-${index}`);
    const treatmentId = ids.find((id) => usesHtmlJobPostingDescription(id, 50));
    const controlId = ids.find((id) => !usesHtmlJobPostingDescription(id, 50));
    const baseDigest = 'renderer-input';
    const htmlDigest = `${baseDigest}|v16-jobposting-description-html=html`;

    expect(treatmentId).toBeDefined();
    expect(controlId).toBeDefined();
    expect(jobPostingDescriptionRenderDataDigest(baseDigest, treatmentId, 0)).toBe(baseDigest);
    expect(jobPostingDescriptionRenderDataDigest(baseDigest, controlId, 0)).toBe(baseDigest);
    expect(jobPostingDescriptionRenderDataDigest(baseDigest, treatmentId, 50)).toBe(htmlDigest);
    expect(jobPostingDescriptionRenderDataDigest(baseDigest, controlId, 50)).toBe(baseDigest);
    expect(jobPostingDescriptionRenderDataDigest(baseDigest, treatmentId, 100)).toBe(htmlDigest);
    expect(jobPostingDescriptionRenderDataDigest(baseDigest, controlId, 100)).toBe(htmlDigest);
    expect(jobPostingDescriptionRenderDataDigest(baseDigest, treatmentId, 0)).toBe(baseDigest);
  });

  it('keeps control output byte-for-byte and gives reused and new pages the same result for equal input', () => {
    const jobId = Array.from({ length: 100 }, (_, index) => `v16-treatment-${index}`)
      .find((candidate) => usesHtmlJobPostingDescription(candidate, 50));
    expect(jobId).toBeDefined();
    const input = '<p>Ricerca e selezione del personale.</p><ul><li>Esperienza richiesta</li></ul>';
    const legacy = 'Ricerca e selezione del personale. Esperienza richiesta';
    const newPageDescription = selectJobPostingDescription(jobId, 50, legacy, input);
    const reusedPageDescription = selectJobPostingDescription(jobId, 50, legacy, input);

    expect(newPageDescription).toBe(reusedPageDescription);
    expect(newPageDescription).toBe(input);

    const controlId = Array.from({ length: 100 }, (_, index) => `v16-control-${index}`)
      .find((candidate) => !usesHtmlJobPostingDescription(candidate, 50));
    expect(controlId).toBeDefined();
    expect(selectJobPostingDescription(controlId, 50, legacy, input)).toBe(legacy);
  });
});
