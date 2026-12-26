// A push that would lose an archive page left online stops and changes nothing.
// Real publisher; see shard-retained-pages.test.ts for every case.
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

import { loadRetainedList } from '../scripts/ci/shard-retained.mjs';
import { ARCHIVE, FIRST, LIVE, expectStopped, expectStopped2, head, push, root, scope, seed, useShard } from './helpers/shardPush';

useShard();

it('stops on every way to lose a kept page, and leaves the shard as it was', () => {
  seed();
  expect(push(LIVE, { retained: ARCHIVE }).status).toBe(0);
  const before = head();
  const env = { SHARD_SHRINK_GUARD_PCT: '95' };
  // No build says a word about them: neither listed nor rendered.
  expectStopped2(push(LIVE, { env }), before, /conservata finora, non rifatta e non dichiarata/);
  expectStopped2(push({ ...LIVE, old1: FIRST.old1, old2: FIRST.old2 }, { mode: 'full', env }), before, /old3/);
  // The list forgets one, or names one that is not online.
  expectStopped(push(LIVE, { retained: ['old1', 'old3'] }), before, /pagine conservate sparite senza dichiarazione, per esempio .*old2/);
  expectStopped(push(LIVE, { retained: [...ARCHIVE, 'never'] }), before, /never\/index\.html: conservata ma assente dal pubblicato/);
  // Closed today and declared written, and it is not in dist.
  expectStopped(push({ job: LIVE.job, nude: FIRST.nude }, { retained: ARCHIVE, written: ['other'] }), before, /other\/index\.html: dichiarata scritta/);
  // The list got lost, or is not the one the build made.
  expectStopped(push(LIVE, { retained: ARCHIVE, list: null }), before, /dichiara 3 pagine conservate ma l'elenco manca/);
  expectStopped(push(LIVE, { retained: ARCHIVE, declared: { sha256: '0'.repeat(64), retained: 3 } }), before, /non è quella dichiarata/);
}, 120_000);

it('reads no list that is cut or not its own', () => {
  const header = JSON.stringify({ type: 'header', version: 1, locale: 'en' });
  const footer = (rows: number) => JSON.stringify({ type: 'footer', rows });
  const row = `R\t${scope}/old1/index.html`;
  const read = (text: string) => {
    const file = path.join(root, 'en.txt');
    fs.writeFileSync(file, text);
    return [...loadRetainedList(file, { locale: 'en', scope }).R];
  };
  expect(read(`${header}\n${row}\n${footer(1)}\n`)).toEqual(['old1/index.html']);
  for (const text of ['', `${header}\n${row}\n`, `${header}\n${row}\n${footer(2)}\n`, `${header.replace('en', 'de')}\n${row}\n${footer(1)}\n`]) {
    expect(() => read(text)).toThrow();
  }
});
