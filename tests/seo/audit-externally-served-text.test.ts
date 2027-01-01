import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { factory as informationGain } from '../../scripts/audit-information-gain.mjs';
import { factory as contentDuplicates } from '../../scripts/audit-content-duplicates.mjs';
import { factory as linkAnchorText } from '../../scripts/audit-link-anchor-text.mjs';

it('misura il testo locale e ignora le copie degli articoli serviti dal corpus', async () => {
  const distDir = resolve('dist-fixture');
  const html = `<html><body><main><h1>Guida pratica</h1><p>${'Parole della guida di esempio. '.repeat(15)}</p><a href="/guida/">Qui</a></main></body></html>`;
  const auditors = [informationGain({ distDir }), contentDuplicates({ distDir }), linkAnchorText({ distDir })];
  for (const auditor of auditors) {
    const before = await auditor.report();
    auditor.collect(resolve(distDir, 'articoli-frontaliere/test/index.html'), html);
    auditor.collect(resolve(distDir, 'de/grenzgaenger-artikel/test.html'), html);
    expect(await auditor.report()).toEqual(before);
    auditor.collect(resolve(distDir, 'it', 'guida', 'index.html'), html);
    expect(await auditor.report()).not.toEqual(before);
  }
});
