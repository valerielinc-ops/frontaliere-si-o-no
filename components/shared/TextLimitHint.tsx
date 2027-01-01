import { useTranslation } from '@/services/i18n';

/** Silent until the text comes near its limit. */
const NEAR = 0.8;

/**
 * The counter of a text field that has a limit: nothing while there is room, the characters left from 80% on, how
 * many are too many past the limit. The field itself carries no `maxLength`: the browser would cut a pasted text
 * without a word. Whoever uses it does not send a text over the limit.
 *
 * @param length the length the server counts (a text it trims is counted trimmed)
 */
export default function TextLimitHint({ length, max, id }: { length: number; max: number; id?: string }) {
  const { t } = useTranslation();
  if (!(max > 0) || length < max * NEAR) return null;
  const over = length - max;
  return (
    <span id={id} role="status" data-text-limit={over > 0 ? 'over' : 'near'} className={`mt-1 block text-xs font-normal ${over > 0 ? 'text-danger' : 'text-subtle'}`}>
      {over > 0 ? t('textLimit.over', { count: String(over), max: String(max) }) : t('textLimit.left', { count: String(-over), max: String(max) })}
    </span>
  );
}
