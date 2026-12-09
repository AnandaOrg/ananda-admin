'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useFmt } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Button, Card, EmptyState, ErrorState, Eye, Icon, KeyValue, KpiTile, ListCard, PageHeader, PageSkeleton, Pill, Plus, Table, Truck, UploadSimple, UserPlus, type Column } from '@/components/ui';
import { AddWarehouseSheet, ContractSheet, WarehouseChips, WarehousePicker, useCanManageWarehouses, useWarehouses, type WarehouseInfo } from '@/components/warehouses';
import { NoteViewSheet } from './DeliverySheets';
import { useWhen } from './ToShip';
import { daysAgo, type DeliveredRow, type WarehouseOverview } from './types';
import css from '../warehouse.module.css';

const sameMonth = (iso: string) => {
  const a = new Date(iso);
  const n = new Date();
  return a.getFullYear() === n.getFullYear() && a.getMonth() === n.getMonth();
};

type Row =
  | { kind: 'ship'; key: string; orderId: string; number: string; customerName: string; city: string | null; when: string; cartons: number; rest: boolean; note: null }
  | { kind: 'done'; key: string; orderId: string; number: string; customerName: string; city: string | null; when: string; cartons: number; rest: boolean; note: DeliveredRow };

/** Warehouse & shipments for Admins (FR-WH-1): what the warehouse has to ship, every signed note, the last count. */
export function Overview() {
  const t = useTranslations('warehouse');
  const tc = useTranslations('common');
  const router = useRouter();
  const { dateShort, date, num } = useFmt();
  const { canEdit, readOnly } = useSession();
  const when = useWhen(true);
  const [view, setView] = useState<DeliveredRow | null>(null);
  // 9 Dec 2026: one warehouse at a time, its contract, and Add warehouse.
  const [wh, setWh] = useState('');
  const [adding, setAdding] = useState(false);
  const [contractFor, setContractFor] = useState<WarehouseInfo | null>(null);
  const manage = useCanManageWarehouses();
  const sites = useWarehouses();
  const q = useQuery({ queryKey: ['warehouse', 'overview', wh], queryFn: () => api.get<WarehouseOverview>(`/warehouse${wh ? `?warehouse=${wh}` : ''}`) });

  if (q.isLoading) return <PageSkeleton />;
  if (q.error || !q.data) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const d = q.data;
  const last = d.tiles.lastCount;
  const site = sites.data?.find((w) => w.id === d.warehouse.id) ?? null;
  const kicker = d.warehouse.isMain ? t('sites.kickerMain', { name: d.warehouse.name }) : t('sites.kickerOther', { name: d.warehouse.name });
  const header = (
    <PageHeader
      crumbs={[{ label: tc('nav.warehouse') }]}
      kicker={kicker}
      title={t('title')}
      actions={
        <span className="row wrap">
          <WarehousePicker value={d.warehouse.id} onChange={setWh} onAdd={manage ? () => setAdding(true) : undefined} />
          {manage && (
            <Button size="sm" icon={Plus} onClick={() => setAdding(true)}>
              {t('sites.add')}
            </Button>
          )}
          <Link href="/warehouse?view=phone" className="an-btn secondary sm">
            <Icon as={Truck} size="sm" />
            {t('sites.phoneView')}
          </Link>
        </span>
      }
    />
  );
  const sheets = (
    <>
      <NoteViewSheet row={view} onClose={() => setView(null)} />
      {manage && <AddWarehouseSheet open={adding} onClose={() => setAdding(false)} onAdded={setWh} />}
      {manage && <ContractSheet open={!!contractFor} onClose={() => setContractFor(null)} warehouse={contractFor} />}
    </>
  );
  const contract = site && <ContractCard w={site} onUpload={manage ? () => setContractFor(site) : undefined} />;

  if (d.toShip.length === 0 && d.delivered.length === 0 && !d.warehouse.isMain) {
    return (
      <div className="page">
        {header}
        <WarehouseChips value={d.warehouse.id} onChange={setWh} />
        <div className="kpis" style={{ ['--n' as string]: 3 }}>
          <KpiTile label={t('tiles.toShip')} value="0" sub={t('tiles.nothingWaiting')} />
          <KpiTile label={t('tiles.delivered')} value="0" sub={t('tiles.noneYet')} />
          <KpiTile label={t('tiles.lastCount')} value={last ? dateShort(last.at) : t('tiles.noCount')} sub={t('tiles.noCountSub')} />
        </div>
        {contract}
        <Card>
          <EmptyState icon={Truck} title={t('sites.nothingShips', { name: d.warehouse.name })} text={t('sites.nothingShipsText')} />
        </Card>
        {sheets}
      </div>
    );
  }

  if (d.toShip.length === 0 && d.delivered.length === 0) {
    return (
      <div className="page">
        {header}
        {contract}
        <Card>
          <EmptyState
            icon={Truck}
            title={t('empty.title')}
            text={t('empty.text')}
            action={
              canEdit('users') && !readOnly ? (
                <Link href="/users?new=1" className="an-btn primary">
                  <Icon as={UserPlus} size="sm" />
                  {t('empty.invite')}
                </Link>
              ) : undefined
            }
          />
        </Card>
        {sheets}
      </div>
    );
  }

  const rows: Row[] = [
    ...d.toShip.map((o) => ({ kind: 'ship' as const, key: `s-${o.id}`, orderId: o.id, number: o.number, customerName: o.customerName, city: o.city, when: when(o.sentAt), cartons: o.totalCartons, rest: o.partDelivered, note: null })),
    ...d.delivered.map((n) => ({ kind: 'done' as const, key: `d-${n.id}`, orderId: n.orderId, number: n.number, customerName: n.customerName, city: n.city, when: date(n.deliveredAt), cartons: n.deliveredCartons, rest: n.part, note: n })),
  ];

  const status = (r: Row) =>
    r.kind === 'ship' ? <Pill tone={r.rest ? 'warn' : 'info'}>{r.rest ? t('status.rest') : t('status.toShip')}</Pill> : <Pill tone="good">{r.rest ? t('status.part') : t('status.delivered')}</Pill>;

  const columns: Column<Row>[] = [
    {
      key: 'order',
      header: t('cols.order'),
      render: (r) => (
        <>
          <span className="nm">{r.customerName}</span>
          <span className="sb">
            <bdi>{r.number}</bdi>
          </span>
        </>
      ),
    },
    { key: 'to', header: t('cols.deliversTo'), render: (r) => r.city ?? '—' },
    { key: 'when', header: t('cols.when'), type: 'date', render: (r) => r.when },
    { key: 'cartons', header: t('cols.cartons'), type: 'count', render: (r) => <bdi>{num(r.cartons)}</bdi> },
    { key: 'status', header: t('cols.status'), type: 'status', render: status },
    {
      key: 'note',
      header: <span className="sr-only">{t('note.view')}</span>,
      type: 'amount',
      render: (r) =>
        r.note?.signedNoteId ? (
          <button
            type="button"
            className="an-iconbtn"
            aria-label={`${t('note.view')} · ${r.number}`}
            onClick={(e) => {
              e.stopPropagation();
              setView(r.note);
            }}
          >
            <Icon as={Eye} />
          </button>
        ) : null,
    },
  ];

  const lastToday = last && daysAgo(last.at) === 0;

  return (
    <div className="page">
      {header}
      <div className="kpis" style={{ ['--n' as string]: 3 }}>
        <KpiTile label={t('tiles.toShip')} value={num(d.tiles.toShipOrders)} sub={d.tiles.toShipNumbers.length ? d.tiles.toShipNumbers.join(', ') : t('tiles.nothingWaiting')} />
        <KpiTile label={t('tiles.delivered')} value={num(d.tiles.deliveredThisMonth)} sub={d.tiles.deliveredThisMonth ? t('tiles.withNotes') : t('tiles.noneYet')} />
        <KpiTile
          label={t('tiles.lastCount')}
          value={!last ? t('tiles.noCount') : lastToday ? t('tiles.today') : dateShort(last.at)}
          sub={last && sameMonth(last.at) ? t('tiles.counted', { n: last.cartons }) : t('tiles.noCountSub')}
        />
      </div>

      {contract}

      <Card flush className="only-wide">
        <Table columns={columns} rows={rows} rowKey={(r) => r.key} picker={{ id: 'warehouse', locked: ['order', 'status', 'note'], defaults: ['when', 'cartons'], priority: ['when', 'cartons', 'to'] }} onRow={(r) => router.push(`/sales/${r.orderId}`)} />
        <div className={`body-sm muted ${css.strip}`}>
          {t('foot')}
        </div>
      </Card>
      <div className="list-cards only-phone">
        {rows.map((r) => (
          <ListCard
            key={r.key}
            onClick={r.note ? () => setView(r.note) : () => router.push(`/sales/${r.orderId}`)}
            title={r.customerName}
            amount={r.when}
            sub={
              <>
                <bdi>{r.number}</bdi>
                {r.city && ` · ${r.city}`} · {t('card.cartons', { n: r.cartons })}
              </>
            }
            status={status(r)}
          />
        ))}
      </div>
      {sheets}
    </div>
  );
}

/** Warehouse and contract (prototype 9 Dec): who runs it, where it is, who to call, and the signed contract. */
function ContractCard({ w, onUpload }: { w: WarehouseInfo; onUpload?: () => void }) {
  const t = useTranslations('warehouse');
  const { date } = useFmt();
  const c = w.contract;
  const dash = '—';
  return (
    <Card
      title={t('sites.cardTitle')}
      action={
        c && onUpload ? (
          <Button size="sm" icon={UploadSimple} onClick={onUpload}>
            {t('sites.replaceContract')}
          </Button>
        ) : undefined
      }
    >
      <div className={css.contract}>
        <KeyValue
          items={[
            [t('sites.operator'), w.operator || dash],
            [t('sites.address'), w.address || dash],
            [t('sites.contact'), w.contactName || w.contactPhone ? [w.contactName, w.contactPhone && <bdi key="p">{w.contactPhone}</bdi>].filter(Boolean).reduce<React.ReactNode[]>((a, x, i) => (i ? [...a, ' · ', x] : [x]), []) : dash],
            [t('sites.usedFor'), w.usedFor || dash],
          ]}
        />
        {c ? (
          <KeyValue
            items={[
              [
                t('sites.contract'),
                <span key="f" className="row tight">
                  <bdi>{c.fileName ?? t('sites.contractFile')}</bdi>
                  <a className="an-iconbtn" href={`/api/documents/${c.documentId}/file`} target="_blank" rel="noreferrer" aria-label={`${t('sites.viewContract')} · ${w.name}`}>
                    <Icon as={Eye} size="sm" />
                  </a>
                </span>,
              ],
              [t('sites.signedOn'), c.signedOn ? date(c.signedOn) : dash],
              [t('sites.renewsOn'), c.renewsOn ? date(c.renewsOn) : dash],
              [t('sites.fees'), c.fees || dash],
            ]}
          />
        ) : (
          <div className="stack tight">
            <span className="body-strong">{t('sites.noContract')}</span>
            <span className="body-sm muted">{t('sites.noContractText')}</span>
            {onUpload && (
              <span>
                <Button size="sm" variant="primary" icon={UploadSimple} onClick={onUpload}>
                  {t('sites.uploadContract')}
                </Button>
              </span>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
