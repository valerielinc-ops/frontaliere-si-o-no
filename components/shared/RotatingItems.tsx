import { useEffect, useState, type ReactNode } from 'react';

const ROTATION_MS = 15_000;

/**
 * `size` items at a time out of a longer list, moving on every 15 seconds.
 * The position is state of this component: kept in App it re-rendered the
 * whole page at every step, in the middle of whatever the reader was doing.
 * `listKey` identifies the list: a different one starts from its first item.
 */
export function RotatingItems<T>({ items, listKey, size, children }: {
  items: readonly T[];
  listKey: string;
  size: number;
  children: (item: T) => ReactNode;
}) {
  const [position, setPosition] = useState({ listKey, index: 0 });
  const index = position.listKey === listKey ? position.index : 0;
  const rotates = items.length > size;

  useEffect(() => {
    if (!rotates) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    const interval = window.setInterval(() => {
      setPosition((current) => ({
        listKey,
        index: current.listKey === listKey ? (current.index + 1) % items.length : 1,
      }));
    }, ROTATION_MS);
    return () => window.clearInterval(interval);
  }, [items.length, listKey, rotates]);

  const visible = rotates
    ? Array.from({ length: size }, (_, offset) => items[(index + offset) % items.length])
    : items;
  return <>{visible.map((item) => children(item))}</>;
}
