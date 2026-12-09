'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { ActionError, Button, Chips, DateField, FileUpload, Plus, SelectPill, Sheet, TextField, Warehouse as WarehouseIcon, type MenuItem } from '@/components/ui';

/** A place stock is kept (9 Dec 2026). `contract` is only sent to Admins and Finance. */
export interface WarehouseInfo {
  id: string;
  name: string;
  isMain: boolean;
  operator: string | null;
  address: string | null;
  contactName: string | null;
  contactPhone: string | null;
  usedFor: string | null;
  units: number;
  contract?: { documentId: string; fileName: string | null; uploadedAt: string; uploadedBy: string | null; signedOn: string | null; renewsOn: string | null; fees: string | null } | null;
}

export function useWarehouses(enabled = true) {
  return useQuery({ queryKey: ['warehouses'], queryFn: () => api.get<WarehouseInfo[]>('/warehouses'), enabled });
}

/**
 * The warehouse dropdown for page headers (prototype 9 Dec): "All warehouses" (when `withAll`), each
 * warehouse with whether stock is there, and Add warehouse at the bottom for Admins. On the phone the
 * same choice is a row of chips (`WarehouseChips`).
 */
export function WarehousePicker({ value, onChange, withAll, onAdd }: { value: string; onChange: (id: string) => void; withAll?: boolean; onAdd?: () => void }) {
  const t = useTranslations('warehouse');
  const list = useWarehouses();
  const all = list.data ?? [];
  if (!all.length) return null;
  const current = all.find((w) => w.id === value);
  const items: MenuItem[] = [
    ...(withAll ? [{ key: 'all', label: t('sites.all'), detail: t('sites.allDetail', { names: all.map((w) => w.name).join(t('sites.and')) }), selected: !value, onSelect: () => onChange('') }] : []),
    ...all.map((w) => ({ key: w.id, label: w.name, detail: w.units > 0 ? t('sites.hasStock') : t('sites.noStock'), selected: w.id === value, onSelect: () => onChange(w.id) })),
    ...(onAdd ? [{ key: 'add', label: t('sites.add'), icon: Plus, onSelect: onAdd }] : []),
  ];
  return <SelectPill icon={WarehouseIcon} label={t('sites.label')} value={current?.name ?? (withAll ? t('sites.all') : (all[0]?.name ?? ''))} items={items} />;
}

/** Phone: the warehouse choice as chips; hidden while there is only one warehouse. */
export function WarehouseChips({ value, onChange, withAll }: { value: string; onChange: (id: string) => void; withAll?: boolean }) {
  const t = useTranslations('warehouse');
  const all = useWarehouses().data ?? [];
  if (all.length < 2) return null;
  const options = [...(withAll ? [{ value: '', label: t('sites.all') }] : []), ...all.map((w) => ({ value: w.id, label: w.name }))];
  return <Chips label={t('sites.label')} value={value} onChange={onChange} options={options} />;
}

/** Add warehouse (prototype 9 Dec): name, operator, address, contact name and phone, then the signed contract. */
export function AddWarehouseSheet({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded?: (id: string) => void }) {
  const t = useTranslations('warehouse');
  const [f, setF] = useState({ name: '', operator: '', address: '', contactName: '', contactPhone: '', usedFor: '' });
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    if (open) {
      setF({ name: '', operator: '', address: '', contactName: '', contactPhone: '', usedFor: '' });
      setFile(null);
    }
  }, [open]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const add = useAction(
    async () => {
      const r = await api.post<{ id: string }>('/warehouses', { ...f, usedFor: f.usedFor || undefined });
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('data', JSON.stringify({}));
        await api.post(`/warehouses/${r.id}/contract`, fd);
      }
      return r;
    },
    {
      success: t('sites.added'),
      onDone: (r) => {
        onClose();
        onAdded?.(r.id);
      },
    },
  );
  const dirty = Object.values(f).some(Boolean) || !!file;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('sites.add')}
      sub={t('sites.addSub')}
      dirty={dirty}
      footer={
        <Button variant="primary" block busy={add.busy} onClick={() => add.mutate(undefined)}>
          {t('sites.add')}
        </Button>
      }
    >
      <div className="stack">
        <TextField label={t('sites.name')} placeholder={t('sites.namePh')} value={f.name} onChange={set('name')} error={add.fields.name} />
        <TextField label={t('sites.operator')} placeholder={t('sites.operatorPh')} value={f.operator} onChange={set('operator')} error={add.fields.operator} />
        <TextField label={t('sites.address')} placeholder={t('sites.addressPh')} value={f.address} onChange={set('address')} error={add.fields.address} />
        <TextField label={t('sites.contactName')} placeholder={t('sites.contactNamePh')} value={f.contactName} onChange={set('contactName')} error={add.fields.contactName} autoComplete="off" />
        <TextField label={t('sites.contactPhone')} placeholder="+359 …" inputMode="tel" value={f.contactPhone} onChange={set('contactPhone')} error={add.fields.contactPhone} autoComplete="off" />
        <TextField label={t('sites.usedFor')} placeholder={t('sites.usedForPh')} value={f.usedFor} onChange={set('usedFor')} error={add.fields.usedFor} />
        <div className="stack tight">
          <span className="overline">{t('sites.contract')}</span>
          <FileUpload file={file} onPick={setFile} onRemove={() => setFile(null)} />
        </div>
        <p className="caption muted">{t('sites.teamNote')}</p>
        <ActionError action={add} />
      </div>
    </Sheet>
  );
}

/** Upload or replace a warehouse's signed contract, with its dates and fees. */
export function ContractSheet({ open, onClose, warehouse }: { open: boolean; onClose: () => void; warehouse: WarehouseInfo | null }) {
  const t = useTranslations('warehouse');
  const [file, setFile] = useState<File | null>(null);
  const [signedOn, setSignedOn] = useState('');
  const [renewsOn, setRenewsOn] = useState('');
  const [fees, setFees] = useState('');
  useEffect(() => {
    if (!open) return;
    setFile(null);
    setSignedOn(warehouse?.contract?.signedOn ?? '');
    setRenewsOn(warehouse?.contract?.renewsOn ?? '');
    setFees(warehouse?.contract?.fees ?? '');
  }, [open, warehouse]);
  const save = useAction(
    () => {
      const fd = new FormData();
      if (file) fd.append('file', file);
      fd.append('data', JSON.stringify({ signedOn: signedOn || undefined, renewsOn: renewsOn || undefined, fees: fees || undefined }));
      return api.post(`/warehouses/${warehouse!.id}/contract`, fd);
    },
    { success: t('sites.contractSaved'), onDone: onClose },
  );
  const replacing = !!warehouse?.contract;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={replacing ? t('sites.replaceContract') : t('sites.uploadContract')}
      sub={warehouse?.name}
      dirty={!!file}
      footer={
        <Button variant="primary" block busy={save.busy} disabled={!file} onClick={() => save.mutate(undefined)}>
          {replacing ? t('sites.replaceContract') : t('sites.uploadContract')}
        </Button>
      }
    >
      <div className="stack">
        <FileUpload file={file} onPick={setFile} onRemove={() => setFile(null)} />
        {save.fields.file && <span className="an-help error">{save.fields.file}</span>}
        <DateField label={t('sites.signedOn')} value={signedOn} onChange={setSignedOn} error={save.fields.signedOn} />
        <DateField label={t('sites.renewsOn')} value={renewsOn} onChange={setRenewsOn} min={signedOn || undefined} error={save.fields.renewsOn} />
        <TextField label={t('sites.fees')} placeholder={t('sites.feesPh')} value={fees} onChange={(e) => setFees(e.target.value)} error={save.fields.fees} />
        {replacing && <p className="caption muted">{t('sites.replaceNote')}</p>}
        <ActionError action={save} />
      </div>
    </Sheet>
  );
}

/** Admins (scope "all") change warehouses; the warehouse team only sees them. */
export function useCanManageWarehouses() {
  const { canEdit, readOnly, isAdmin } = useSession();
  return (canEdit('inventory') || canEdit('warehouse')) && isAdmin && !readOnly;
}

