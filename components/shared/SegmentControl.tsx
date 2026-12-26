import { isValidElement, createElement, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface SegmentOption {
 key: string;
 label: string;
 icon?: LucideIcon | ReactNode;
}

interface SegmentControlProps {
 options: readonly SegmentOption[];
 value: string;
 onChange: (key: string) => void;
 /** Tailwind text class for the active segment, e.g. 'text-section-confronti' */
 activeTextClass?: string;
 /** sm = compact (text-xs, min-h-11) for form fields. md = default. */
 size?: 'sm' | 'md';
}

const sizeStyles = {
 sm: { container: 'min-h-11', button: 'text-xs', iconSize: 14 },
 md: { container: '', button: 'text-sm py-2.5', iconSize: 16 },
} as const;

export function SegmentControl({
 options,
 value,
 onChange,
 activeTextClass = 'text-accent',
 size = 'md',
}: SegmentControlProps) {
 const s = sizeStyles[size];
 return (
 <div className={`flex gap-1 bg-segment-container-bg rounded-xl p-1 ${s.container}`} role="group">
 {options.map((opt) => {
 const isActive = value === opt.key;
 const IconEl = opt.icon;
 return (
 <button
 key={opt.key}
 onClick={() => onChange(opt.key)}
 aria-pressed={isActive}
 aria-label={opt.label}
 className={`flex-1 flex items-center justify-center gap-2 rounded-lg ${IconEl ? 'px-4' : 'min-w-0 px-2 text-center leading-tight'} ${s.button} font-bold transition-[color,background-color,box-shadow,transform] ${
 isActive
 ? `bg-segment-active-bg ${activeTextClass} shadow-sm`
 : 'text-muted hover:text-strong'
 }`}
 >
 {IconEl && (isValidElement(IconEl)
 ? IconEl
 : createElement(IconEl as LucideIcon, { size: s.iconSize })
 )}
 {/* Sotto `sm` l'icona basta da sola; senza icona resta solo il testo, quindi va mostrato. */}
 <span className={IconEl ? 'hidden sm:inline' : 'min-w-0 break-words'}>{opt.label}</span>
 </button>
 );
 })}
 </div>
 );
}
