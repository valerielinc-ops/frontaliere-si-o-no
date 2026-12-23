import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Draws `children` when they are about to come on screen; until then a box of
 * the same height, so nothing moves when they arrive.
 */
export function WhenNear({ height, children }: { height: string; children: ReactNode }) {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (near || !element) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { rootMargin: '600px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [near]);

  return near ? <>{children}</> : <div ref={ref} style={{ height }} aria-hidden="true" />;
}
