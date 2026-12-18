import type { Locale } from '@/services/i18n';

export const PASTE_LINK_EXPLAINER_VIDEOS: Partial<Record<Locale, {
  src: string;
  poster: string;
  captions: string;
  durationSec: number;
}>> = {};
