import React, { useEffect, useRef, useState } from 'react';
import AdSenseBanner from '@/components/shared/AdSenseBanner';
import { AD_SLOTS, AD_SLOT_VIEWPORT_ROOT_MARGIN, resolveSlotPlaceholderMinHeight } from '@/services/adsenseSlots';
import { isJobListEndEligible, tagJobListEndArm, takeJobListEndArm } from '@/services/jobListEndExperiment';

/**
 * The one ad that closes a job list; listend-v1 picks its unit when the list end
 * comes near the viewport (the banner requests its ad there anyway) and keeps it.
 */
const JobListEndAd: React.FC<{ className: string }> = ({ className }) => {
  const holder = useRef<HTMLDivElement>(null);
  // null = in the test but not near the viewport yet.
  const [picked, setPicked] = useState(() => (
    isJobListEndEligible() && typeof IntersectionObserver !== 'undefined' ? null : { arm: takeJobListEndArm() }
  ));
  const arm = picked?.arm ?? null;

  useEffect(() => {
    if (picked || !holder.current) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      setPicked({ arm: takeJobListEndArm() });
    }, { rootMargin: AD_SLOT_VIEWPORT_ROOT_MARGIN });
    observer.observe(holder.current);
    return () => observer.disconnect();
  }, [picked]);

  useEffect(() => {
    if (arm) void tagJobListEndArm(arm).catch(() => {});
  }, [arm]);

  if (!picked) {
    const { slot, format } = AD_SLOTS.JOBLIST_END_MULTIPLEX;
    return (
      <div
        ref={holder}
        className={className}
        style={{ minHeight: resolveSlotPlaceholderMinHeight(slot, format, undefined, window.innerWidth) }}
        data-joblist-end-pending=""
      />
    );
  }

  const unit = arm === 'display' ? AD_SLOTS.JOBLIST_END_DISPLAY : AD_SLOTS.JOBLIST_END_MULTIPLEX;
  return <AdSenseBanner adSlot={unit.slot} adFormat={unit.format} className={className} />;
};

export default JobListEndAd;
