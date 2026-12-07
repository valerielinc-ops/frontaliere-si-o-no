import type React from 'react';
import { Trash2 } from 'lucide-react';

export interface FamilyMember {
 id: string;
 relationship: 'spouse' | 'child' | 'parent' | 'sibling' | 'other';
 birthYear?: string;
 liveTogether: boolean;
 dependent: boolean;
}

// ─── Family member row ──────────────────────────────────────

const FamilyMemberRow: React.FC<{
 member: FamilyMember;
 onUpdate: (m: FamilyMember) => void;
 onRemove: () => void;
 disabled: boolean;
 t: (key: string) => string;
 idPrefix?: string;
}> = ({ member, onUpdate, onRemove, disabled, t, idPrefix = '' }) => {
 const currentYear = new Date().getFullYear();
 return (
 <div className="flex flex-col sm:flex-row gap-2 p-3 bg-surface-alt/40 rounded-xl border border-edge">
 <div className="flex-1 grid grid-cols-2 gap-2">
 <div>
 <label htmlFor={`rel-${idPrefix}${member.id}`} className="text-xs font-bold text-muted uppercase">{t('profile.family.relationship')}</label>
 <select
 id={`rel-${idPrefix}${member.id}`}
 value={member.relationship}
 onChange={(e) => onUpdate({ ...member, relationship: e.target.value as FamilyMember['relationship'] })}
 disabled={disabled}
 className="w-full px-3 py-1.5 bg-surface border border-edge rounded-lg text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 <option value="spouse">{t('profile.family.spouse')}</option>
 <option value="child">{t('profile.family.child')}</option>
 <option value="parent">{t('profile.family.parent')}</option>
 <option value="sibling">{t('profile.family.sibling')}</option>
 <option value="other">{t('profile.family.other')}</option>
 </select>
 </div>
 <div>
 <label htmlFor={`year-${idPrefix}${member.id}`} className="text-xs font-bold text-muted uppercase">{t('profile.family.birthYear')}</label>
 <input
 id={`year-${idPrefix}${member.id}`}
 type="number"
 inputMode="numeric"
 min={1920}
 max={currentYear}
 value={member.birthYear || ''}
 onChange={(e) => onUpdate({ ...member, birthYear: e.target.value })}
 disabled={disabled}
 placeholder={t('profile.family.optional')}
 className="w-full px-3 py-1.5 bg-surface border border-edge rounded-lg text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 />
 </div>
 </div>
 <div className="flex items-center gap-3 sm:gap-2">
 <label className="flex items-center gap-1 text-xs font-medium text-subtle cursor-pointer">
 <input
 type="checkbox"
 checked={member.dependent}
 onChange={(e) => onUpdate({ ...member, dependent: e.target.checked })}
 disabled={disabled}
 className="rounded border-edge text-accent focus-visible:ring-accent"
 />
 {t('profile.family.dependent')}
 </label>
 <label className="flex items-center gap-1 text-xs font-medium text-subtle cursor-pointer">
 <input
 type="checkbox"
 checked={member.liveTogether}
 onChange={(e) => onUpdate({ ...member, liveTogether: e.target.checked })}
 disabled={disabled}
 className="rounded border-edge text-accent focus-visible:ring-accent"
 />
 {t('profile.family.liveTogether')}
 </label>
 {!disabled && (
 <button
 type="button"
 onClick={onRemove}
 className="p-1 text-danger hover:text-danger hover:bg-danger-subtle rounded-lg transition-colors"
 aria-label={t('profile.family.remove')}
 >
 <Trash2 size={14} />
 </button>
 )}
 </div>
 </div>
 );
};

export default FamilyMemberRow;
