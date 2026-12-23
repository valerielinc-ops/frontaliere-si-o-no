import { useEffect, useState } from 'react';
import { loadNavArm, watchJobLink, type NavArm } from '@/services/navExperiment';

/**
 * Enrolls the visitor of a job surface in nav-v1 and returns the `ref` its job
 * links need: nothing outside the `document` arm.
 */
export function useNavExperiment(): typeof watchJobLink | undefined {
  const [arm, setArm] = useState<NavArm | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadNavArm().then((resolved) => {
      if (!cancelled) setArm(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return arm === 'document' ? watchJobLink : undefined;
}
