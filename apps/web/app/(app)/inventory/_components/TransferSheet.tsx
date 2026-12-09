'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { FLAVOURS, UNITS_PER_CARTON, type CartonsByFlavour } from '@ananda/shared';
import { api } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { ActionError, Button, CartonsEditor, Select, Sheet, TextField } from '@/components/ui';
import { useWarehouses } from '@/components/warehouses';
import type { InventoryOverview } from './types';

/**
 * Move stock between warehouses (9 Dec 2026, e.g. beach-season stock from Sofia to Varna). Only what is
 * free at the source can move; the oldest best-before dates go first.
 */
export function TransferSheet({ open, onClose, toId: presetTo }: { open: boolean; onClose: () => void; /** The warehouse to fill, e.g. the one chosen in Inventory. */ toId?: string }) {
  const t = useTranslations('inventory');
  const sites = useWarehouses(open).data ?? [];
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [cartons, setCartons] = useState<CartonsByFlavour>({});
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!open || !sites.length) return;
    const main = sites.find((w) => w.isMain) ?? sites[0];
    const to = presetTo && presetTo !== main.id ? presetTo : (sites.find((w) => !w.isMain)?.id ?? '');
    setToId(to);
    setFromId(to === main.id ? (sites.find((w) => w.id !== main.id)?.id ?? '') : main.id);
    setCartons({});
    setNote('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sites.length, presetTo]);
  const source = useQuery({ queryKey: ['inventory', 'overview', fromId], queryFn: () => api.get<InventoryOverview>(`/inventory?warehouse=${fromId}`), enabled: open && !!fromId });
  const free = Object.fromEntries(FLAVOURS.map((f) => [f, Math.max(0, Math.floor((source.data?.flavours.find((x) => x.flavour === f)?.available ?? 0) / UNITS_PER_CARTON))])) as CartonsByFlavour;
  const total = FLAVOURS.reduce((s, f) => s + (cartons[f] ?? 0), 0);
  const to = sites.find((w) => w.id === toId);
  const move = useAction(() => api.post('/inventory/transfers', { fromId, toId, cartons, note: note.trim() || undefined }), {
    success: t('transfer.done', { name: to?.name ?? '' }),
    successAction: { label: t('movements.title'), href: '/inventory/movements' },
    onDone: onClose,
  });
  const options = sites.map((w) => ({ value: w.id, label: w.name }));
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('transfer.title')}
      sub={t('transfer.sub')}
      dirty={total > 0}
      footer={
        <Button variant="primary" block busy={move.isPending} disabled={!total || !fromId || !toId || fromId === toId} onClick={() => move.mutate(undefined)}>
          {t('transfer.cta', { n: total, name: to?.name ?? '' })}
        </Button>
      }
    >
      <div className="stack">
        <div className="row">
          <Select
            className="grow"
            label={t('transfer.from')}
            value={fromId}
            onChange={(e) => {
              setFromId(e.target.value);
              setCartons({});
              if (e.target.value === toId) setToId(sites.find((w) => w.id !== e.target.value)?.id ?? '');
            }}
            options={options}
            error={move.fields.fromId}
          />
          <Select className="grow" label={t('transfer.to')} value={toId} onChange={(e) => setToId(e.target.value)} options={options.filter((o) => o.value !== fromId)} error={move.fields.toId} />
        </div>
        <div className="stack tight">
          <label>{t('transfer.cartons')}</label>
          <CartonsEditor value={cartons} onChange={setCartons} max={free} />
          {move.fields.cartons && <span className="an-help error">{move.fields.cartons}</span>}
          {FLAVOURS.map((f) => move.fields[`cartons.${f}`] && <span key={f} className="an-help error">{f.toUpperCase()}: {move.fields[`cartons.${f}`]}</span>)}
        </div>
        <TextField label={t('transfer.note')} placeholder={t('transfer.notePh')} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        <ActionError action={move} />
      </div>
    </Sheet>
  );
}
