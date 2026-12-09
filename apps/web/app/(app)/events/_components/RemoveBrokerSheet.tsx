'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { useFmt } from '@/lib/format';
import { useAction } from '@/lib/hooks';
import { ActionError, Button, KeyValue, Sheet, TextArea } from '@/components/ui';
import type { EventDetail } from './types';

type Sale = EventDetail['sales'][number];

/**
 * Remove broker (prototype 9 Dec): asks to confirm, shows what they sold here and the commission they keep,
 * and takes an optional message that goes into the notification they get.
 */
export function RemoveBrokerSheet({ eventId, eventName, broker, onClose }: { eventId: string; eventName: string; broker: Sale | null; onClose: () => void }) {
  const t = useTranslations('events');
  const tc = useTranslations('common');
  const { money } = useFmt();
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (broker) setMessage('');
  }, [broker]);
  const remove = useAction(() => api.post(`/events/${eventId}/brokers/${broker!.brokerId}/remove`, { message: message.trim() || undefined }), {
    success: t('brokers.removedToast', { name: broker?.name ?? '', event: eventName }),
    onDone: onClose,
  });
  const first = broker?.name.split(' ')[0] ?? '';
  return (
    <Sheet
      open={!!broker}
      onClose={onClose}
      title={t('brokers.removeTitle')}
      dirty={!!message.trim()}
      footer={
        <div className="row">
          <Button className="grow" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button className="grow" writes busy={remove.isPending} onClick={() => remove.mutate(undefined)}>
            {t('brokers.remove')}
          </Button>
        </div>
      }
    >
      {broker && (
        <div className="stack">
          <h3 className="h3">{t('brokers.removeQuestion', { name: broker.name, event: eventName })}</h3>
          <p className="body-sm muted">{t('brokers.removeText', { name: broker.name })}</p>
          <KeyValue
            items={[
              [t('brokers.soldHere'), t('cartons', { n: broker.cartons })],
              [t('brokers.keeps'), <bdi key="c">{money(broker.commissionCents)}</bdi>],
            ]}
          />
          <TextArea label={t('brokers.message', { name: first })} placeholder={t('brokers.messagePh')} rows={3} maxLength={200} value={message} onChange={(e) => setMessage(e.target.value)} error={remove.fields.message} />
          <p className="caption muted">{t('brokers.removeNote')}</p>
          <ActionError action={remove} />
        </div>
      )}
    </Sheet>
  );
}
