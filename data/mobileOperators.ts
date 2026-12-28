// Single source of truth for mobile plan comparisons.
export interface MobileOperator {
 name: string;
 slug: string;
 country: 'IT' | 'CH';
 monthlyCost: number;
 dataGB: number | string; // number or"illimitati"
 minutes: number | string;
 sms: number | string;
 roamingInSwitzerland?: {
 included: boolean;
 costPerDay?: number;
 monthlyFee?: number;
 costPerMB?: number;
 costPerMinute?: number;
 dataLimit?: number | string;
 notes: string;
 };
 roamingInItaly?: {
 included: boolean;
 costPerDay?: number;
 monthlyFee?: number;
 costPerMB?: number;
 costPerMinute?: number;
 dataLimit?: number | string;
 notes: string;
 };
 color: string;
 features: string[];
 setupCost: number;
 contractType: 'prepagato' | 'abbonamento';
 website?: string;
 sourceUrl: string;
 checkedOn: string;
 /** Last day of the advertised offer (YYYY-MM-DD), as stated by the operator. */
 offerEndsOn?: string;
 /** Price without the offer, when the operator states it. */
 regularMonthlyCost?: number;
}

export const MOBILE_OPERATORS: MobileOperator[] = [
 // Italian Operators
 {
 name: 'Iliad',
 slug: 'iliad',
 country: 'IT',
 monthlyCost: 9.99,
 dataGB: 250,
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInSwitzerland: {
 included: false,
 monthlyFee: 4.99,
 dataLimit: 5,
 notes: 'Opzione "5 GB in Svizzera" 4.99€/mese per 5 GB dati. Attivabile una volta al mese, si disattiva dopo 30 gg. Senza opzione: tariffe Extra UE.'
 },
 setupCost: 9.99,
 contractType: 'prepagato',
 color: 'from-danger-strong to-warning-strong',
 features: ['Top 250 Plus — 250 GB + 5G', 'Opzione CH 4.99€ per 5 GB', 'Prezzo per sempre'],
 website: 'https://www.iliad.it/offerte-iliad-mobile.html',
 sourceUrl: 'https://www.iliad.it/offerte-iliad-mobile.html',
 checkedOn: '2026-05',
 },
 {
 name: 'ho. Mobile',
 slug: 'ho-mobile',
 country: 'IT',
 monthlyCost: 6.95,
 dataGB: 150,
 minutes: 'illimitati',
 sms: 200,
 roamingInSwitzerland: {
 included: true,
 dataLimit: 11.4,
 notes: 'Roaming CH gratuito come UE dall\'8 settembre 2025 (Roam Like At Home esteso). FUP roaming UE/CH 11.4 GB per la fascia 6.95€ (calcolata sul prezzo del piano).'
 },
 setupCost: 2.99,
 contractType: 'prepagato',
 color: 'from-success-strong to-success-strong',
 features: ['Roam Like Home CH dal 09/2025', 'Rete Vodafone', '5G incluso', 'Da 6.95€ per sempre'],
 website: 'https://www.ho-mobile.it/tutte-le-offerte.html',
 sourceUrl: 'https://www.ho-mobile.it/tutte-le-offerte.html',
 checkedOn: '2026-05',
 },
 {
 name: 'Vodafone',
 slug: 'vodafone-it',
 country: 'IT',
 monthlyCost: 9.95,
 dataGB: 150,
 minutes: 'illimitati',
 sms: 200,
 roamingInSwitzerland: {
 included: true,
 dataLimit: 32,
 notes: 'Roaming CH come Italia dal 5 settembre 2025 per clienti offerte Privati. Vodafone Start: 32 GB UE+UK+Svizzera inclusi.'
 },
 setupCost: 10,
 contractType: 'prepagato',
 color: 'from-danger-strong to-danger-strong-hover',
 features: ['32 GB roaming CH inclusi', 'Roam Like Home CH dal 09/2025', '5G disponibile'],
 website: 'https://www.vodafone.it/offerte/mobile',
 sourceUrl: 'https://www.vodafone.it/offerte/mobile',
 checkedOn: '2026-05',
 },
 {
 name: 'TIM Mobile Digital',
 slug: 'tim',
 country: 'IT',
 monthlyCost: 9.99,
 dataGB: 150,
 minutes: 'illimitati',
 sms: 200,
 roamingInSwitzerland: {
 included: false,
 monthlyFee: 5,
 dataLimit: 5,
 notes: 'TIM Opzione Svizzera 5€/mese: 5 GB + 500 min (250 chiamate CH/IT, 250 in ricezione). Condizioni lette a maggio 2026, da riverificare con TIM. Solo prepagati TIM.'
 },
 setupCost: 10,
 contractType: 'prepagato',
 color: 'from-accent-strong to-accent-strong-hover',
 features: ['150 GB in 5G ULTRA', 'Opzione CH 5€ per 5 GB + 500 min', 'Copertura eccellente'],
 website: 'https://www.tim.it/offerte/mobile',
 sourceUrl: 'https://www.tim.it/offerte/mobile',
 checkedOn: '2026-05',
 },
 {
 name: 'WindTre',
 slug: 'windtre',
 country: 'IT',
 monthlyCost: 14.99,
 dataGB: 'illimitati',
 minutes: 'illimitati',
 sms: 200,
 roamingInSwitzerland: {
 included: false,
 monthlyFee: 19.99,
 dataLimit: 15,
 notes: 'Travel Pass Svizzera Monthly 19.99€/30 gg: 15 GB + 200 min + 100 SMS. Attivazione 2.99€. Alternativa Weekly 9.99€/7 gg.'
 },
 setupCost: 0,
 contractType: 'abbonamento',
 color: 'from-warning-strong to-warning-strong-hover',
 features: ['Giga illimitati in Italia', 'Travel Pass CH 19.99€/15 GB', 'Buona copertura'],
 website: 'https://www.windtre.it/offerte-all-estero/travel-pass-svizzera',
 sourceUrl: 'https://www.windtre.it/offerte-all-estero/travel-pass-svizzera',
 checkedOn: '2026-05',
 },
 {
 name: 'Very Mobile',
 slug: 'very-mobile',
 country: 'IT',
 monthlyCost: 6.99,
 dataGB: 200,
 minutes: 'illimitati',
 sms: 200,
 roamingInSwitzerland: {
 included: false,
 costPerMB: 4.88,
 costPerMinute: 0.49,
 notes: 'Roaming CH non in Roam-Like-Home, ma opzione "Giga Svizzera" 10 GB a 4.99€/settimana (attivazione gratis, si rinnova solo se usata). Senza opzione: tariffe Extra UE 0.49€/min, 0.16€/SMS, 4.88€/MB.'
 },
 setupCost: 0,
 contractType: 'prepagato',
 color: 'from-danger-strong to-danger-strong-hover',
 features: ['200 GB + 5G Full Speed', 'SIM e spedizione gratis', 'Rete WindTre', 'Opzione Giga Svizzera 10 GB 4.99€/sett'],
 website: 'https://www.verymobile.it/offerte',
 sourceUrl: 'https://www.verymobile.it/offerte',
 checkedOn: '2026-05',
 },
 {
 name: 'Fastweb Mobile',
 slug: 'fastweb-mobile',
 country: 'IT',
 monthlyCost: 9.95,
 dataGB: 150,
 minutes: 'illimitati',
 sms: 200,
 roamingInSwitzerland: {
 included: true,
 dataLimit: 32,
 notes: 'Fastweb Mobile Start: 32 GB roaming UE+UK+Svizzera (17 GB normativi + 15 GB extra). Min illim, 200 SMS in fair use.'
 },
 setupCost: 10,
 contractType: 'prepagato',
 color: 'from-warning-strong to-warning-strong-hover',
 features: ['32 GB roaming CH inclusi', 'Rete WindTre', 'Ottimo rapporto qualità/prezzo'],
 website: 'https://www.fastweb.it/adsl-fibra-ottica/fastweb-mobile-start/',
 sourceUrl: 'https://www.fastweb.it/adsl-fibra-ottica/fastweb-mobile-start/',
 checkedOn: '2026-12-28',
 },
 {
 name: 'Spusu Oltreconfine',
 slug: 'spusu-oltreconfine',
 country: 'IT',
 monthlyCost: 9.98,
 dataGB: 150,
 minutes: 2000,
 sms: 500,
 roamingInSwitzerland: {
 included: true,
 dataLimit: 10,
 notes: '10 GB inclusi in Svizzera + 2000 min verso numeri CH/IT/UE/UK. Bonus 2026: 14,87 GB UE roaming. Rete WindTre.'
 },
 setupCost: 0,
 contractType: 'prepagato',
 color: 'from-info-strong to-warning-strong',
 features: ['10 GB CH + 2000 min CH', 'Pensato per chi viaggia in CH', 'Rete WindTre IT (4G+)'],
 website: 'https://www.spusu.it/spusuoltreconfine',
 sourceUrl: 'https://www.spusu.it/spusuoltreconfine',
 checkedOn: '2026-12-28',
 },

 // Swiss Operators
 {
 name: 'Swisscom blue M',
 slug: 'swisscom',
 country: 'CH',
 monthlyCost: 81.80,
 dataGB: 'illimitati',
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInItaly: {
 included: true,
 dataLimit: 40,
 notes: '40 GB UE/UK a velocità max, poi throttle a 128 kbit/s. Min/SMS illim. Per i nuovi contratti 49.90 CHF/mese nei primi 12 mesi, poi 81.80.'
 },
 setupCost: 0,
 contractType: 'abbonamento',
 color: 'from-accent-strong-hover to-accent-strong-hover',
 features: ['Rete migliore CH', '40 GB UE alta velocità', 'Premium'],
 website: 'https://www.swisscom.ch/en/residential/mobile-subscription/blue-mobile-m.html',
 sourceUrl: 'https://www.swisscom.ch/en/residential/mobile-subscription/blue-mobile-m.html',
 checkedOn: '2026-12-28',
 },
 {
 name: 'Salt Travel',
 slug: 'salt-travel',
 country: 'CH',
 monthlyCost: 29.95,
 dataGB: 'illimitati',
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInItaly: {
 included: true,
 dataLimit: 20,
 notes: 'Dati illimitati UE/USA/CAN (20 GB high-speed) + 100 min in roaming. Sconto -68% a vita online.'
 },
 setupCost: 0,
 contractType: 'abbonamento',
 color: 'from-warning-strong to-warning-strong-hover',
 features: ['Dati illimitati CH+UE', '20 GB high-speed roaming', 'Sconto -68% a vita'],
 website: 'https://www.salt.ch/en/mobile/plans/travel',
 sourceUrl: 'https://www.salt.ch/en/mobile/plans/travel',
 checkedOn: '2026-12-28',
 offerEndsOn: '2026-12-28',
 regularMonthlyCost: 96.95,
 },
 {
 name: 'Salt Swiss Max',
 slug: 'salt-swiss-max',
 country: 'CH',
 monthlyCost: 21.95,
 dataGB: 'illimitati',
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInItaly: {
 included: true,
 dataLimit: 1,
 notes: 'Solo 1 GB roaming UE incluso. Sconto -68% a vita online. Per chi usa poco il roaming.'
 },
 setupCost: 0,
 contractType: 'abbonamento',
 color: 'from-warning-strong to-warning-strong',
 features: ['Dati illimitati CH', 'Solo 1 GB roaming UE', 'Sconto -68% a vita'],
 website: 'https://www.salt.ch/en/mobile/plans/swiss-max',
 sourceUrl: 'https://www.salt.ch/en/mobile/plans/swiss-max',
 checkedOn: '2026-12-28',
 offerEndsOn: '2026-12-28',
 regularMonthlyCost: 73.95,
 },
 {
 name: 'Sunrise Swiss Travel+',
 slug: 'sunrise',
 country: 'CH',
 monthlyCost: 39.90,
 dataGB: 'illimitati',
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInItaly: {
 included: true,
 dataLimit: 'illimitati',
 notes: 'Dati/min illimitati in 8 paesi UE — Italia inclusa (DE/AT/FR/IT/LI/GR/ES/PT). + 3 GB extra nel resto di Europa/USA/CAN. Esente da rincaro 08/2026.'
 },
 setupCost: 0,
 contractType: 'abbonamento',
 color: 'from-warning-strong to-danger-strong-hover',
 features: ['Illim 8 paesi UE (Italia inclusa)', '+ 3 GB extra USA/CAN', 'Min/SMS illim'],
 website: 'https://www.sunrise.ch/en/mobile/swiss-travel-product-page',
 sourceUrl: 'https://www.sunrise.ch/en/mobile/swiss-travel-product-page',
 checkedOn: '2026-05',
 },
 {
 name: 'Yallo Europe',
 slug: 'yallo',
 country: 'CH',
 monthlyCost: 86,
 dataGB: 'illimitati',
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInItaly: {
 included: true,
 dataLimit: 'illimitati',
 notes: 'Dati illimitati UE/USA/CAN/Turchia + 60 min chiamate in roaming. Rete Sunrise 5G fino a 2 Gbit/s.'
 },
 setupCost: 59,
 contractType: 'prepagato',
 color: 'from-warning to-warning-strong',
 features: ['Roaming UE illimitato', 'Rete Sunrise 5G', '60 min chiamate roaming'],
 website: 'https://www.yallo.ch/en/mobile-products/yallo_europe',
 sourceUrl: 'https://www.yallo.ch/en/mobile-products/yallo_europe',
 checkedOn: '2026-12-28',
 },
 {
 name: 'Wingo Europe Go',
 slug: 'wingo',
 country: 'CH',
 monthlyCost: 27.95,
 dataGB: 'illimitati',
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInItaly: {
 included: true,
 dataLimit: 8,
 notes: '8 GB UE/UK + 100 min chiamate UE/UK. Dati e chiamate illimitati in CH. Sconto a vita per chi ordina entro il 19 gennaio 2027.'
 },
 setupCost: 59,
 contractType: 'prepagato',
 color: 'from-info-strong to-accent-strong-hover',
 features: ['Rete Swisscom 5G', 'Illim CH + 8 GB UE', '100 min roaming UE'],
 website: 'https://www.wingo.ch/it/mobile/wingo-europe-go',
 sourceUrl: 'https://www.wingo.ch/it/mobile/wingo-europe-go',
 checkedOn: '2026-12-28',
 offerEndsOn: '2027-01-19',
 regularMonthlyCost: 75,
 },
 {
 name: 'Aldi Mobile CH Swiss Unlimited Extra',
 slug: 'aldi-mobile-ch',
 country: 'CH',
 monthlyCost: 29.90,
 dataGB: 'illimitati',
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInItaly: {
 included: true,
 dataLimit: 5,
 notes: 'Dati illimitati CH + 5 GB roaming UE/USA/CAN. Min/SMS illim in CH.'
 },
 setupCost: 1,
 contractType: 'prepagato',
 color: 'from-surface-muted to-surface-muted-hover',
 features: ['Rete Sunrise 5G', 'Illim CH + 5 GB UE', 'Attivazione 1 CHF'],
 website: 'https://www.aldi-mobile.ch',
 sourceUrl: 'https://www.aldi-mobile.ch',
 checkedOn: '2026-12-28',
 offerEndsOn: '2026-12-31',
 },
 {
 name: 'Migros Mobile Swiss Travel',
 slug: 'm-budget-mobile',
 country: 'CH',
 monthlyCost: 29.95,
 dataGB: 'illimitati',
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInItaly: {
 included: true,
 dataLimit: 10,
 notes: 'Chiamate, SMS e dati illimitati in Svizzera; 10 GB e 100 minuti in UE/UK.'
 },
 setupCost: 0,
 contractType: 'abbonamento',
 color: 'from-info-strong to-success-strong',
 features: ['Rete Swisscom', 'Dati illimitati in Svizzera', '10 GB in UE/UK'],
 website: 'https://shop.m-budget.migros.ch/it/abbonamenti-mobili/swiss-travel',
 sourceUrl: 'https://shop.m-budget.migros.ch/it/abbonamenti-mobili/swiss-travel',
 checkedOn: '2026-12-28',
 },
 {
 name: 'Digitec Connect',
 slug: 'digitec-connect',
 country: 'CH',
 monthlyCost: 25,
 dataGB: 3,
 minutes: 'illimitati',
 sms: 'illimitati',
 roamingInItaly: {
 included: true,
 dataLimit: 1,
 notes: '1 GB roaming UE/USA. Family+Friends di 5: data flat nazionale a 25 CHF/sub. Senza attivazione.'
 },
 setupCost: 0,
 contractType: 'abbonamento',
 color: 'from-success-strong to-accent-strong-hover',
 features: ['Rete Sunrise', 'No attivazione', 'Sconto Family+Friends'],
 website: 'https://www.digitecconnect.ch',
 sourceUrl: 'https://www.digitecconnect.ch',
 checkedOn: '2026-05',
 }
];

/**
 * The list as it stands on a given day: once an offer has ended, a plan with a
 * stated regular price shows that price instead of the expired one.
 */
export function mobilePlansOn(dayIso: string): MobileOperator[] {
 return MOBILE_OPERATORS.map((operator) => mobilePlanOn(operator, dayIso));
}

/** One plan as it is sold on that day: past its offer it costs the regular price, when that is known. */
export function mobilePlanOn(operator: MobileOperator, dayIso: string): MobileOperator {
 const { offerEndsOn, regularMonthlyCost, ...plan } = operator;
 if (offerEndsOn === undefined || offerEndsOn >= dayIso || regularMonthlyCost === undefined) return operator;
 return { ...plan, monthlyCost: regularMonthlyCost };
}
