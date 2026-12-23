import type { Locale } from '@/services/i18n';

export const PASTE_LINK_EXPLAINER_VIDEOS: Partial<Record<Locale, {
  src: string;
  poster: string;
  captions: string;
  durationSec: number;
  /** The price the narration says: the page shows the video only while it matches. */
  priceEurCents: number;
}>> = {
  it: {
    src: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-it.8dfe80d8.mp4',
    poster: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-it.8e5dea0f.jpg',
    captions: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-it.347e88fe.vtt',
    durationSec: 42.566,
    priceEurCents: 299,
  },
  en: {
    src: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-en.07732478.mp4',
    poster: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-en.ad5b4c98.jpg',
    captions: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-en.165094a8.vtt',
    durationSec: 45.266,
    priceEurCents: 299,
  },
  de: {
    src: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-de.5cd8f532.mp4',
    poster: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-de.a7e643ee.jpg',
    captions: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-de.5d4b91c4.vtt',
    durationSec: 46.266,
    priceEurCents: 299,
  },
  fr: {
    src: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-fr.b182108a.mp4',
    poster: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-fr.737ab14c.jpg',
    captions: 'https://cdn.frontaliereticino.ch/images/social/paste-link/paste-link-fr.501e9528.vtt',
    durationSec: 45.5,
    priceEurCents: 299,
  },
};
