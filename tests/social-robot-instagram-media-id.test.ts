import { describe, expect, it } from 'vitest';
import { instagramConfigureMedia, instagramRequestName } from '../scripts/social-robot/lib/flows.mjs';

const ACCOUNT = '900100';
const captions = new Set(['Testo del post']);
const answer = (media: Record<string, unknown> = {}, status = 'ok') => ({
  status,
  media: { pk: '3512345678901234567', user: { pk: ACCOUNT }, caption: { text: 'Testo del post' }, ...media },
});

describe('ID del post Instagram', () => {
  it('legge la forma testuale di pk e quella «pk_account» di id', () => {
    expect(instagramConfigureMedia(answer(), ACCOUNT, captions)).toEqual({ id: '3512345678901234567' });
    expect(instagramConfigureMedia(
      answer({ pk: 3512345678901234567, id: `3512345678901234567_${ACCOUNT}`, user: undefined }), ACCOUNT, captions,
    )).toEqual({ id: '3512345678901234567' });
  });

  it.each([
    ['status', answer({}, 'fail')],
    ['status', { status: 'ok' }],
    ['id', answer({ pk: 3512345678901234567 })],
    ['id', answer({ pk: undefined, id: '3512345678901234567_777' })],
    ['author', answer({ user: { pk: '777' } })],
    ['caption', answer({ caption: { text: 'Un altro testo' } })],
    ['caption', answer({ caption: null })],
  ])('rifiuta e dice quale controllo non passa: %s', (refused, payload) => {
    expect(instagramConfigureMedia(payload, ACCOUNT, captions)).toEqual({ refused });
  });

  it('del traffico tiene solo il nome delle richieste di pubblicazione', () => {
    expect(instagramRequestName('https://www.instagram.com/api/v1/media/configure_to_clips/?token=x')).toBe('www.instagram.com/api/v1/media/configure_to_clips/');
    expect(instagramRequestName('https://i.instagram.com/rupload_igvideo/clip_1766999999999')).toBe('i.instagram.com/rupload_igvideo/clip_N');
    expect(instagramRequestName('https://www.instagram.com/graphql/query', 'PolarisCreateClipMutation')).toBe('graphql:PolarisCreateClipMutation');
    expect(instagramRequestName('https://www.instagram.com/graphql/query', 'PolarisFeedRootQuery')).toBe('');
    expect(instagramRequestName('https://example.com/api/v1/media/configure/')).toBe('');
  });
});
