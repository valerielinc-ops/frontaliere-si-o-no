import React, { useEffect, useState } from 'react';
import AdSenseBanner from '@/components/shared/AdSenseBanner';
import { AD_SLOTS } from '@/services/adsenseSlots';
import { tagJobListEndArm, takeJobListEndArm } from '@/services/jobListEndExperiment';

/** The one ad that closes a job list; listend-v1 picks its unit, fixed from the first render. */
const JobListEndAd: React.FC<{ className: string }> = ({ className }) => {
  const [arm] = useState(takeJobListEndArm);

  useEffect(() => {
    if (arm) void tagJobListEndArm(arm).catch(() => {});
  }, [arm]);

  const unit = arm === 'display' ? AD_SLOTS.JOBLIST_END_DISPLAY : AD_SLOTS.JOBLIST_END_MULTIPLEX;
  return <AdSenseBanner adSlot={unit.slot} adFormat={unit.format} className={className} />;
};

export default JobListEndAd;
