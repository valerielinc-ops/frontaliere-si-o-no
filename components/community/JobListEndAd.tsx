import React, { useEffect, useState } from 'react';
import AdSenseBanner from '@/components/shared/AdSenseBanner';
import { AD_SLOTS, resolveSlotPlaceholderMinHeight } from '@/services/adsenseSlots';
import { loadJobListEndArm, peekJobListEndArm } from '@/services/jobListEndExperiment';

/** The one ad that closes a job list; listend-v1 picks its unit. */
const JobListEndAd: React.FC<{ className: string }> = ({ className }) => {
  const [arm, setArm] = useState(peekJobListEndArm);

  useEffect(() => {
    if (arm !== undefined) return;
    let cancelled = false;
    void loadJobListEndArm().then((resolved) => {
      if (!cancelled) setArm(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [arm]);

  const multiplex = AD_SLOTS.JOBLIST_END_MULTIPLEX;
  if (arm === undefined) {
    // No ad request before the arm is known; keep the multiplex's room meanwhile.
    const minHeight = resolveSlotPlaceholderMinHeight(multiplex.slot, multiplex.format, undefined, window.innerWidth);
    return <div className={className} style={{ minHeight }} aria-hidden="true" data-ft-listend-pending="" />;
  }

  const unit = arm === 'display' ? AD_SLOTS.JOBLIST_END_DISPLAY : multiplex;
  return <AdSenseBanner adSlot={unit.slot} adFormat={unit.format} className={className} />;
};

export default JobListEndAd;
