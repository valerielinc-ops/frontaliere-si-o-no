import React from 'react';
import ComparisonBlocks from '@/components/shared/ComparisonBlocks';
import { EXCHANGE_COMPARISON, EXCHANGE_COMPARISON_TABLE_ID } from '@/build-plugins/comparisons/exchangeComparison';
import { useTranslation } from '@/services/i18n';

const ExchangeComparison: React.FC = () => {
 const { locale } = useTranslation();
 return <ComparisonBlocks tableId={EXCHANGE_COMPARISON_TABLE_ID} blocks={EXCHANGE_COMPARISON[locale]} />;
};

export default ExchangeComparison;
