import React from 'react';
import ComparisonBlocks from '@/components/shared/ComparisonBlocks';
import { renderUnemploymentComparison, UNEMPLOYMENT_COMPARISON_PATH } from '@/build-plugins/comparisons/unemploymentComparison';
import { useTranslation } from '@/services/i18n';

const UnemploymentComparison: React.FC = () => {
 const { locale } = useTranslation();
 return <ComparisonBlocks tableId="unemployment-comparison" blocks={renderUnemploymentComparison(UNEMPLOYMENT_COMPARISON_PATH, locale)} />;
};

export default UnemploymentComparison;
