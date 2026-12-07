import ProfileFamilyMemberRow, { type FamilyMember } from './ProfileFamilyMemberRow';
import { useState } from 'react';
import { useTranslation } from '@/services/i18n';
import { editCandidateCvData } from '@/services/candidateJobProfile';
import type { UserCvProfileRecord } from '@/services/profileFirestore';

const fields = [
  'fullName', 'email', 'phone', 'headline', 'workPosition', 'workplace', 'age', 'gender', 'familySituation',
  'frontaliereType', 'municipality', 'children', 'familyMembers', 'familyMembersList', 'preferredDogana',
  'preferredLanguage', 'grossSalary', 'permitExpiry', 'skills', 'languages', 'experienceSummary', 'previousPositions',
] as const;

export default function CandidateCvDataEditor({ record, onChange }: { record: UserCvProfileRecord; onChange: () => Promise<void> }) {
  const { t, locale } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<{ field: string; text: string; list: boolean } | null>(null);
  const [editingMember, setEditingMember] = useState<FamilyMember | null>(null);
  const data = record.profile as Record<string, unknown> | undefined;
  if (!data) return null;

  const change = async (action: 'edit' | 'delete' | 'delete_all', field?: string) => {
    if (action === 'delete_all' && !window.confirm(t('profile.cv.data.deleteAllConfirm'))) return;
    setBusy(true);
    setFailed(false);
    try {
      const value = action === 'edit' && editing
        ? editing.list ? editing.text.split('\n').map(item => item.trim()).filter(Boolean) : editing.text
        : undefined;
      await editCandidateCvData(record.userId, action, field, value);
      setEditing(null);
      await onChange();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const changeMember = async (action: 'edit' | 'delete', member: FamilyMember) => {
    setBusy(true);
    setFailed(false);
    try {
      await editCandidateCvData(record.userId, action, 'familyMembersList', action === 'edit' ? member : undefined, member.id);
      setEditingMember(null);
      await onChange();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="space-y-3 text-sm text-body">
      <summary className="cursor-pointer py-2 font-semibold">{t('profile.cv.data.title')}</summary>
      {fields.map(field => {
        const value = data[field];
        if (!value || Array.isArray(value) && !value.length) return null;
        if (field === 'familyMembersList' && Array.isArray(value)) return (
          <div key={field} className="space-y-2 border-t border-edge pt-2">
            <p className="font-semibold">{t('profile.cv.data.familyMembersList')}</p>
            {(value as FamilyMember[]).map(member => {
              const activeEdit = editingMember?.id === member.id ? editingMember : null;
              const decision = record.cvFamilyMemberDecisions?.[member.id];
              return (
                <div key={member.id}>
                  <ProfileFamilyMemberRow member={activeEdit || member} onUpdate={setEditingMember}
                    onRemove={() => void changeMember('delete', member)} disabled={busy || !activeEdit} t={t} idPrefix="cv-" />
                  <p className="text-xs text-subtle">{decision
                    ? `${t('profile.cv.import.profileOrigin')} · ${new Date(decision.confirmedAt).toLocaleDateString(locale)}`
                    : t('profile.cv.data.fromCv')}</p>
                  {activeEdit ? (
                    <>
                      <button type="button" disabled={busy} className="min-h-[44px] px-2"
                        onClick={() => void changeMember('edit', activeEdit)}>{t('profile.cv.import.answerConfirm')}</button>
                      <button type="button" disabled={busy} className="min-h-[44px] px-2"
                        onClick={() => setEditingMember(null)}>{t('profile.cv.import.answerCancel')}</button>
                    </>
                  ) : (
                    <>
                      <button type="button" disabled={busy} className="min-h-[44px] px-2"
                        onClick={() => setEditingMember(member)}>{t('profile.cv.import.answerEdit')}</button>
                      <button type="button" disabled={busy} className="min-h-[44px] px-2"
                        onClick={() => void changeMember('delete', member)}>{t('profile.cv.import.answerDelete')}</button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        );
        const text = Array.isArray(value) ? value.join('\n') : String(value);
        const decision = record.cvFieldDecisions?.[field];
        return (
          <div key={field} className="space-y-1 border-t border-edge pt-2">
            <p className="font-semibold">{t(`profile.cv.data.${field}`)}</p>
            {editing?.field === field ? (
              <form onSubmit={event => { event.preventDefault(); void change('edit', field); }}>
                <textarea aria-label={t(`profile.cv.data.${field}`)} className="w-full rounded-md border border-edge bg-surface p-2"
                  required value={editing.text} maxLength={editing.list ? 16000 : 400}
                  onChange={event => setEditing({ ...editing, text: event.target.value })} />
                <button type="submit" disabled={busy} className="min-h-[44px] px-2">{t('profile.cv.import.answerConfirm')}</button>
                <button type="button" disabled={busy} className="min-h-[44px] px-2"
                  onClick={() => setEditing(null)}>{t('profile.cv.import.answerCancel')}</button>
              </form>
            ) : (
              <>
                <p className="whitespace-pre-line break-words">{text}</p>
                <p className="text-xs text-subtle">{decision
                  ? `${t('profile.cv.import.profileOrigin')} · ${new Date(decision.confirmedAt).toLocaleDateString(locale)}`
                  : t('profile.cv.data.fromCv')}</p>
                <button type="button" disabled={busy} className="min-h-[44px] px-2"
                  onClick={() => setEditing({ field, text, list: Array.isArray(value) })}>{t('profile.cv.import.answerEdit')}</button>
                <button type="button" disabled={busy} className="min-h-[44px] px-2"
                  onClick={() => void change('delete', field)}>{t('profile.cv.import.answerDelete')}</button>
              </>
            )}
          </div>
        );
      })}
      <button type="button" disabled={busy} className="min-h-[44px] rounded-md border border-edge px-3"
        onClick={() => void change('delete_all')}>{t('profile.cv.data.deleteAll')}</button>
      {failed && <p role="alert">{t('profile.cv.import.error')}</p>}
    </details>
  );
}
