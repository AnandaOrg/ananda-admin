'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { UPLOAD_ARCHIVE_REASONS, type UploadArchiveReason } from '@ananda/shared';
import { api } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { ActionError, Button, FileText, Icon, Sheet, TextArea } from '@/components/ui';

export interface ArchiveTarget {
  id: string;
  title: string;
  sub: string;
}

/**
 * Archive this file? (prototype 9 Dec): why (uploaded by mistake, wrong order, a newer file replaces it, or
 * something else, which needs a note) and an optional note. Nothing is deleted; the Admin can still open it.
 */
export function ArchiveSheet({ orderId, orderLabel, file, onClose }: { orderId: string; orderLabel: string; file: ArchiveTarget | null; onClose: () => void }) {
  const t = useTranslations('sales');
  const tc = useTranslations('common');
  const [reason, setReason] = useState<UploadArchiveReason | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!file) return;
    setReason(null);
    setNote('');
  }, [file]);
  const other = reason === 'other';
  const ok = !!reason && (!other || !!note.trim());
  const archive = useAction(() => api.post(`/orders/${orderId}/uploads/${file!.id}/archive`, { reason, note: note.trim() || undefined }), { success: t('archive.done'), onDone: onClose });
  return (
    <Sheet
      open={!!file}
      onClose={onClose}
      title={t('archive.title')}
      sub={orderLabel}
      dirty={!!reason || !!note.trim()}
      footer={
        <div className="row">
          <Button className="grow" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button className="grow" variant="primary" disabled={!ok} busy={archive.isPending} onClick={() => archive.mutate(undefined)}>
            {t('archive.cta')}
          </Button>
        </div>
      }
    >
      {file && (
        <div className="stack">
          <div className="an-doc">
            <span className="ico">
              <Icon as={FileText} />
            </span>
            <span className="grow">
              <span className="t">{file.title}</span>
              <span className="sub">{file.sub}</span>
            </span>
          </div>
          <div className="stack tight" role="radiogroup" aria-label={t('archive.why')}>
            <label>{t('archive.why')}</label>
            {UPLOAD_ARCHIVE_REASONS.map((r) => (
              <label key={r} className="row" style={{ cursor: 'pointer', minBlockSize: 'var(--space-7, 44px)' }}>
                <input type="radio" name="archive-reason" checked={reason === r} onChange={() => setReason(r)} />
                <span>{t(`archive.reasons.${r}`)}</span>
              </label>
            ))}
          </div>
          <TextArea
            label={other ? t('archive.noteNeeded') : t('archive.noteOptional')}
            placeholder={other ? t('archive.notePhNeeded') : t('archive.notePh')}
            rows={3}
            maxLength={200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            help={`${note.length} / 200`}
            error={archive.fields.note}
          />
          <p className="caption muted">{t('archive.foot')}</p>
          <ActionError action={archive} />
        </div>
      )}
    </Sheet>
  );
}
