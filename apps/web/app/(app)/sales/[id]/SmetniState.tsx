'use client';

import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { ActionError, Banner, Button } from '@/components/ui';

export type SmetniSyncStatus = 'pending' | 'created' | 'synced' | 'failed' | 'unknown' | 'needs_check' | 'manual' | 'done';

/** The order's state in Smetni (accounting), from GET /orders/:id. Null for brokers and the warehouse. */
export interface OrderSmetni {
  enabled: boolean;
  invoice: { status: SmetniSyncStatus; lastError: string | null; attempts: number; lastAttemptAt: string | null; smetniNumber: string | null } | null;
  creditNotes: Record<string, { status: SmetniSyncStatus; smetniNumber: string | null }>;
}

/** Under "Issue invoice": that Smetni numbers it, and why the last send did not finish. */
export function SmetniInvoiceNote({ orderId, smetni, canIssue }: { orderId: string; smetni: OrderSmetni | null; canIssue: boolean }) {
  const t = useTranslations('sales');
  const newKey = useAction(() => api.post(`/accounting/invoices/${orderId}/new-key`), { success: t('smetni.newKeyDone'), errorToast: true });
  if (!smetni?.enabled || !canIssue) return null;
  const inv = smetni.invoice;
  const stale = inv?.status === 'pending' && inv.lastAttemptAt && Date.now() - new Date(inv.lastAttemptAt).getTime() > 90_000;
  const status = stale ? 'unknown' : inv?.status;
  if (!inv || status === 'synced' || status === 'pending') return <p className="body-sm subtle">{t('smetni.issuedThere')}</p>;
  if (status === 'created') return <Banner tone="info">{t('smetni.created', { number: inv.smetniNumber ?? '' })}</Banner>;
  if (status === 'unknown') return <Banner tone="warn" sub={inv.lastError ?? undefined}>{t('smetni.unknown')}</Banner>;
  if (status === 'needs_check')
    return (
      <Banner
        tone="bad"
        sub={inv.lastError ?? undefined}
        buttons={
          <>
            <Button size="sm" writes busy={newKey.isPending} onClick={() => newKey.mutate(undefined)}>
              {t('smetni.newKey')}
            </Button>
            <ActionError action={newKey} />
          </>
        }
      >
        {t('smetni.needsCheck')}
      </Banner>
    );
  return (
    <Banner tone="bad" sub={inv.lastError ?? undefined}>
      {t('smetni.failed')}
    </Banner>
  );
}

/** On a credit note's row: Smetni can't take credit notes yet, so someone enters it there and ticks it off. */
export function SmetniCreditNote({ documentId, smetni, canIssue }: { documentId: string; smetni: OrderSmetni | null; canIssue: boolean }) {
  const t = useTranslations('sales');
  const entered = useAction(() => api.post(`/accounting/credit-notes/${documentId}/entered`, {}), { success: t('smetni.enteredDone'), errorToast: true });
  const s = smetni?.enabled ? smetni.creditNotes[documentId] : undefined;
  if (!s) return null;
  if (s.status === 'done') return <span className="sub">{t('smetni.inSmetni')}</span>;
  if (s.status !== 'manual') return null;
  return (
    <span className="row">
      <span className="sub">{t('smetni.enterByHand')}</span>
      {canIssue && (
        <Button size="sm" writes busy={entered.isPending} onClick={() => entered.mutate(undefined)}>
          {t('smetni.entered')}
        </Button>
      )}
    </span>
  );
}
