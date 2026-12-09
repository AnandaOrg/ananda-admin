'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { FLAVOURS, UNITS_PER_CARTON } from '@ananda/shared';
import { api } from '@/lib/api';
import { useFmt } from '@/lib/format';
import { useSession } from '@/lib/session';
import {
  ArrowCounterClockwise,
  Banner,
  Button,
  Card,
  EmptyState,
  FlavourName,
  KpiTile,
  ListCard,
  MenuButton,
  PageHeader,
  PageState,
  Pill,
  Plus,
  StockBars,
  Table,
  Tip,
  Truck,
  UserPlus,
  type Column,
} from '@/components/ui';
import { RemoveBrokerSheet } from '../_components/RemoveBrokerSheet';
import { useAction } from '@/lib/hooks';
import { MoveStockSheet, SaleSheet } from '../_components/StockSheets';
import { STATUS_TONE, type EventDetail } from '../_components/types';
import { eventDates } from '../_components/dates';

type Sale = EventDetail['sales'][number];
type Move = EventDetail['movements'][number];
type Expense = NonNullable<EventDetail['expenses']>[number];

/** One event (FR-EVT-3): its own stock, sales by broker and direct costs. */
export default function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useTranslations('events');
  const tc = useTranslations('common');
  const { money, num, date, dateTime, locale } = useFmt();
  const router = useRouter();
  const search = useSearchParams();
  const { readOnly, canView } = useSession();
  const q = useQuery({ queryKey: ['events', id], queryFn: () => api.get<EventDetail>(`/events/${id}`) });
  const [move, setMove] = useState<'to_event' | 'back' | null>(null);
  const [lastDir, setLastDir] = useState<'to_event' | 'back'>('to_event');
  const [sale, setSale] = useState(false);
  const [removing, setRemoving] = useState<Sale | null>(null);
  // A broker answers their invitation (9 Dec 2026); declining takes them off the event.
  const answer = useAction((accept: boolean) => api.post<{ accepted: boolean }>(`/events/${id}/answer`, { accept }), {
    success: (r) => (r.accepted ? t('invite.accepted', { event: q.data?.event.name ?? '' }) : t('invite.declined', { event: q.data?.event.name ?? '' })),
    onDone: (r) => {
      if (!r.accepted) router.push('/events');
    },
    errorToast: true,
  });
  const addBroker = useAction((b: { id: string; name: string }) => api.post(`/events/${id}/brokers`, { brokerId: b.id }).then(() => b), {
    success: (b) => t('brokers.added', { name: b.name }),
    errorToast: true,
  });
  // "0 · move stock" on the list opens the move straight away.
  const wantsMove = search.get('move') === '1';
  useEffect(() => {
    if (wantsMove && q.data?.canEdit && !readOnly) {
      setMove('to_event');
      router.replace(`/events/${id}`);
    }
  }, [wantsMove, q.data?.canEdit, readOnly, router, id]);

  if (!q.data) return <PageState query={q} notFound={{ title: t('detail.notFound'), back: { label: t('detail.backToEvents'), href: '/events' } }} />;
  const d = q.data;
  const e = d.event;
  const mayEdit = d.canEdit && !readOnly;
  const cartons = (units: number) => t('cartons', { n: Math.floor(units / UNITS_PER_CARTON) });
  const dates = eventDates(e.startsOn, e.endsOn, locale);
  const maxBar = Math.max(1, ...d.stock.map((s) => s.movedUnits));
  const openMove = (dir: 'to_event' | 'back') => {
    setLastDir(dir);
    setMove(dir);
  };

  // 9 Dec 2026: every broker on the event, sales or not, with Remove; anyone removed who sold stays listed.
  const brokersEvent = e.sellers !== 'staff';
  const saleSub = (s: Sale) => (!s.onEvent && brokersEvent ? t('brokers.removed') : s.invited ? t('brokers.invited') : s.units === 0 ? t('brokers.noSales') : null);
  const subTone = (s: Sale) => (s.onEvent && s.invited ? 'sb warn' : 'sb');
  const saleCols: Column<Sale>[] = [
    {
      key: 'broker',
      header: t('detail.broker'),
      render: (s) => (
        <>
          <span className="nm">{s.name}</span>
          {saleSub(s) && <span className={subTone(s)}>{saleSub(s)}</span>}
        </>
      ),
    },
    ...FLAVOURS.map((f) => ({
      key: f,
      header: <FlavourName flavour={f} />,
      type: 'count' as const,
      render: (s: Sale) => num(Math.floor(s.byFlavour[f] / UNITS_PER_CARTON)),
    })),
    { key: 'cartons', header: tc('cartons'), type: 'count', render: (s) => num(s.cartons) },
    { key: 'units', header: tc('units'), type: 'count', render: (s) => num(s.units) },
    {
      key: 'commission',
      header: (
        <span className="row end nowrap">
          {t('detail.commission')}
          <Tip text={t('detail.commissionHelp')} />
        </span>
      ),
      type: 'amount',
      render: (s) => <bdi>{money(s.commissionCents)}</bdi>,
    },
    { key: 'taken', header: t('detail.taken'), type: 'amount', render: (s) => <bdi>{money(s.salesCents)}</bdi> },
    ...(mayEdit && brokersEvent
      ? [
          {
            key: 'actions',
            header: t('brokers.actions'),
            type: 'amount' as const,
            render: (s: Sale) =>
              s.onEvent ? (
                <Button size="sm" writes onClick={() => setRemoving(s)} aria-label={t('brokers.removeName', { name: s.name })}>
                  {t('brokers.remove')}
                </Button>
              ) : null,
          },
        ]
      : []),
  ];
  const addBrokerMenu =
    mayEdit && brokersEvent ? (
      d.addableBrokers.length ? (
        <MenuButton
          items={d.addableBrokers.map((b) => ({ key: b.id, label: b.name, detail: t('brokers.getsInvite'), onSelect: () => addBroker.mutate(b) }))}
          trigger={({ open, toggle, ref }) => (
            <Button ref={ref} size="sm" icon={UserPlus} aria-expanded={open} aria-haspopup="menu" busy={addBroker.isPending} onClick={toggle}>
              {t('brokers.add')}
            </Button>
          )}
        />
      ) : (
        <span className="caption muted">{t('brokers.everyone')}</span>
      )
    ) : undefined;
  const moveCols: Column<Move>[] = [
    { key: 'when', header: t('detail.date'), render: (m) => <span className="nowrap">{dateTime(m.createdAt)}</span> },
    { key: 'kind', header: t('detail.what'), render: (m) => t(`detail.kinds.${m.kind}`) },
    { key: 'flavour', header: tc('flavour'), render: (m) => <FlavourName flavour={m.flavour} /> },
    { key: 'cartons', header: tc('cartons'), type: 'count', render: (m) => <bdi>{(m.units > 0 ? '+' : '−') + num(Math.abs(m.units) / UNITS_PER_CARTON)}</bdi> },
    { key: 'by', header: t('detail.who'), render: (m) => m.byName ?? '—' },
  ];
  const costCols: Column<Expense>[] = [
    { key: 'date', header: t('detail.date'), render: (x) => <span className="nowrap">{date(x.spentOn)}</span> },
    { key: 'desc', header: t('detail.description'), render: (x) => <span className="nm">{x.description}</span> },
    { key: 'amount', header: t('detail.amount'), type: 'amount', render: (x) => <bdi>{money(x.netCents)}</bdi> },
  ];

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ label: tc('nav.events'), href: '/events' }, { label: e.name }]}
        kicker={
          <span className="row wrap">
            <bdi>{dates}</bdi> · {e.place} · {t(`kind.${e.kind}`)}
            <Pill tone={STATUS_TONE[e.status]}>{t(`status.${e.status}`)}</Pill>
          </span>
        }
        title={e.name}
        actions={
          mayEdit ? (
            <>
              <Button size="sm" writes icon={ArrowCounterClockwise} onClick={() => openMove('back')} disabled={d.totals.stockUnits <= 0}>
                {t('detail.moveBack')}
              </Button>
              <Button size="sm" writes icon={Plus} onClick={() => setSale(true)} disabled={d.totals.stockUnits <= 0}>
                {t('detail.recordSale')}
              </Button>
              <Button size="sm" variant="primary" icon={Truck} onClick={() => openMove('to_event')}>
                {t('detail.moveTo')}
              </Button>
            </>
          ) : undefined
        }
      />
      {d.myInvite === 'pending' && !readOnly && (
        <Banner
          tone="blue"
          sub={t('invite.text')}
          buttons={
            <>
              <Button size="sm" variant="primary" busy={answer.isPending && answer.variables === true} onClick={() => answer.mutate(true)}>
                {t('invite.accept')}
              </Button>
              <Button size="sm" busy={answer.isPending && answer.variables === false} onClick={() => answer.mutate(false)}>
                {t('invite.decline')}
              </Button>
            </>
          }
        >
          {t('invite.title')}
        </Banner>
      )}
      <div className="kpis" style={{ ['--n' as string]: d.expenses ? 3 : 2 }}>
        <KpiTile label={t('detail.tileStock')} value={num(d.totals.stockUnits)} sub={t('detail.unitsSub', { c: cartons(d.totals.stockUnits) })} />
        <KpiTile label={t('detail.tileSold')} value={money(d.totals.salesCents, true)} sub={t('detail.soldSub', { u: num(d.totals.soldUnits) })} />
        {d.expenses && <KpiTile label={t('detail.tileCosts')} value={money(d.expensesCents ?? 0, true)} sub={t('detail.tileCostsSub')} />}
      </div>

      <Card title={t('detail.stockTitle')}>
        {d.totals.movedUnits <= 0 && d.totals.stockUnits <= 0 ? (
          <EmptyState
            icon={Truck}
            title={t('detail.stockEmptyTitle')}
            text={t('detail.stockEmpty')}
            action={
              mayEdit ? (
                <Button variant="primary" icon={Truck} onClick={() => openMove('to_event')}>
                  {t('detail.moveTo')}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="stock-grid">
            {d.stock.map((s) => (
              <StockBars
                key={s.flavour}
                flavour={s.flavour}
                value={s.cartons}
                max={Math.max(1, Math.floor(maxBar / UNITS_PER_CARTON))}
                detail={
                  <>
                    <span>{t('detail.moved', { c: cartons(s.movedUnits) })}</span>
                    <span>{t('detail.sold', { c: cartons(s.soldUnits) })}</span>
                  </>
                }
              />
            ))}
          </div>
        )}
        <span className="caption muted">
          {d.event.sellers === 'staff' ? t('detail.staffSell') : `${t('detail.invited')}: ${d.brokers.length ? d.brokers.map((a) => a.name).join(', ') : t('noneYet')}`}
        </span>
      </Card>

      <Card flush title={t('detail.salesTitle')} action={addBrokerMenu}>
        {d.sales.length === 0 ? (
          <div className="empty-row">{brokersEvent && mayEdit ? t('brokers.empty') : t('detail.salesEmpty')}</div>
        ) : (
          <>
            <div className="only-wide">
              <Table columns={saleCols} rows={d.sales} rowKey={(s) => s.brokerId} />
            </div>
            <div className="list-cards only-phone" style={{ padding: 'var(--space-3)' }}>
              {d.sales.map((s) => (
                <div key={s.brokerId} className="stack tight">
                  <ListCard title={s.name} amount={money(s.salesCents)} sub={saleSub(s) ?? `${tc('unitsCount', { n: num(s.units) })} · ${t('detail.commission')} ${money(s.commissionCents)}`} />
                  {mayEdit && brokersEvent && s.onEvent && (
                    <Button size="sm" writes onClick={() => setRemoving(s)} aria-label={t('brokers.removeName', { name: s.name })}>
                      {t('brokers.remove')}
                    </Button>
                  )}
                </div>
              ))}
              <span className="caption muted">{t('detail.commissionHelp')}</span>
            </div>
            {brokersEvent && mayEdit && <div className="caption muted" style={{ padding: 'var(--space-3) var(--card-padding)' }}>{t('brokers.note')}</div>}
          </>
        )}
      </Card>

      {d.expenses && canView('expenses') && (
        <Card flush title={t('detail.costsTitle')} action={canView('expenses') ? <Link className="link body-sm" href="/money/expenses">{t('detail.addExpense')}</Link> : undefined}>
          {d.expenses.length === 0 ? (
            <div className="empty-row">{t('detail.costsEmpty')}</div>
          ) : (
            <>
              <div className="only-wide">
                <Table columns={costCols} rows={d.expenses} rowKey={(x) => x.id} />
              </div>
              <div className="list-cards only-phone" style={{ padding: 'var(--space-3)' }}>
                {d.expenses.map((x) => (
                  <ListCard key={x.id} title={x.description} amount={money(x.netCents)} sub={date(x.spentOn)} />
                ))}
              </div>
            </>
          )}
        </Card>
      )}

      <Card flush title={t('detail.historyTitle')}>
        {d.movements.length === 0 ? (
          <div className="empty-row">{t('detail.historyEmpty')}</div>
        ) : (
          <>
            <div className="only-wide">
              <Table columns={moveCols} rows={d.movements} rowKey={(m) => m.id} />
            </div>
            <div className="list-cards only-phone" style={{ padding: 'var(--space-3)' }}>
              {d.movements.map((m) => (
                <ListCard
                  key={m.id}
                 
                  title={t(`detail.kinds.${m.kind}`)}
                  amount={(m.units > 0 ? '+' : '−') + num(Math.abs(m.units) / UNITS_PER_CARTON)}
                  sub={
                    <>
                      {m.flavour.toUpperCase()} · {date(m.createdAt)}
                      {m.byName && ` · ${m.byName}`}
                    </>
                  }
                />
              ))}
            </div>
          </>
        )}
      </Card>

      <MoveStockSheet data={d} open={!!move} direction={move ?? lastDir} onDirection={(x) => openMove(x)} onClose={() => setMove(null)} />
      <SaleSheet data={d} open={sale} onClose={() => setSale(false)} />
      {mayEdit && <RemoveBrokerSheet eventId={id} eventName={e.name} broker={removing} onClose={() => setRemoving(null)} />}
    </div>
  );
}
