// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { activeStoriesSnapshot, storyAppeared } from '../scripts/social-robot/lib/instagram-story.mjs';

// The structure of Business Suite `latest/posts/active_stories` as read on 19-12
// (English UI), with classes, images and icons left out.
const header = '<thead><tr role="row"><th role="columnheader"><div></div></th><th role="columnheader"><div role="heading">Story</div><span>​</span></th>'
  + '<th role="columnheader"><div role="heading">Viewers</div></th><th role="columnheader" aria-sort="descending"><span role="button"><div role="heading">Date published</div></span></th>'
  + '<th role="columnheader"><div role="heading">Status</div></th></tr></thead>';
const row = (duration: string, seconds: number, left: string, published: string, viewers = '') => '<tr role="row">'
  + '<td role="gridcell"><div role="button"><div aria-label="Select item with caption &quot;&quot;"></div></div></td>'
  + `<td role="gridcell"><span>${duration}</span><span role="heading">Video · ${seconds} seconds</span><div>${left}</div><div role="button">Boost</div></td>`
  + `<td role="gridcell">${viewers}</td><td role="gridcell"><div>${published}</div></td><td role="gridcell"><div></div></td></tr>`;
const page = (rows: string[]) => {
  document.body.innerHTML = `<table role="grid" aria-label="A table that shows insights">${header}<tbody>${rows.join('')}</tbody></table>`
    // an unrelated one-cell row elsewhere on the page
    + '<table><tbody><tr><td></td></tr></tbody></table>';
  const s = activeStoriesSnapshot();
  return { ids: s.ids.length ? s.ids : s.rows, empty: false, unreadable: false };
};

afterEach(() => { document.body.innerHTML = ''; });

describe('active stories of Business Suite', () => {
  it('never counts the header row as a story', () => {
    const read = page([row('0:48', 49, '23 hours remaining', '19 December 18:58')]);
    expect(read.ids).toEqual(['published:19 December 18:58']);
  });

  it('knows a story by its publication time, not by its countdown or its viewers', () => {
    const before = page([
      row('0:55', 56, '23 hours remaining', '19 December 18:49'),
      row('0:56', 57, '1 hour remaining', '18 December 20:47'),
    ]);
    // a few minutes later, nothing new published: the countdown and the viewers moved
    const later = page([
      row('0:55', 56, '22 hours remaining', '19 December 18:49', '<img alt="">3'),
      row('0:56', 57, '59 minutes remaining', '18 December 20:47'),
    ]);
    expect(storyAppeared(before, later)).toBe(false);
  });

  it('a new story is one new row, also when an old one expired meanwhile', () => {
    const before = page([
      row('0:55', 56, '23 hours remaining', '19 December 18:49'),
      row('0:56', 57, '1 minute remaining', '18 December 20:47'),
    ]);
    const after = page([
      row('0:48', 49, '23 hours remaining', '19 December 18:58'),
      row('0:55', 56, '23 hours remaining', '19 December 18:49'),
    ]);
    expect(storyAppeared(before, after)).toBe(true);
    expect(after.ids.filter((id) => !before.ids.includes(id))).toEqual(['published:19 December 18:58']);
  });

  it('a table without the publication column still skips its header row', () => {
    document.body.innerHTML = '<table><thead><tr><th>Story</th><th>Status</th></tr></thead><tbody><tr><td>Video · 49 seconds</td><td>Active</td></tr></tbody></table>';
    expect(activeStoriesSnapshot().rows).toEqual(['row:Video · 49 secondsActive']);
  });
});
