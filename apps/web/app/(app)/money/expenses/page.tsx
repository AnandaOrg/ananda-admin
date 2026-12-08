'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { EXPENSE_FORM_CATEGORIES, EXPENSE_PAID_VIA, EXPENSE_STATUS_TONE, isoDate, type ExpensePaidVia, type ExpenseStatus } from '@ananda/shared';
import { api, qs } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { useAsOf } from '@/lib/asof';
import { useFmt } from '@/lib/format';
import { useSession } from '@/lib/session';
import {
  ActionError,
  FileUpload,
  Button,
  CaretDown,
  Card,
  Check,
  Chips,
  DownloadSimple,
  EnvelopeSimple,
  EmptyState,
  FileText,
  Icon,
  KeyValue,
  KpiTile,
  ListCard,
  LoadError,
  MenuButton,
  MoneyField,
  PageHeader,
  PageState,
  Pill,
  Plus,
  Receipt,
  Select,
  Sheet,
  Switch,
  Table,
  TextField,
  Totals,
  Trunc,
  type Column,
} from '@/components/ui';
import { shrinkImage } from '@/lib/image';
import { MonthRangeCalendar, dayRangeLabel, monthName, monthPreset, monthRangeLabel, rangeQuery, useDayRange, type MonthPreset } from '../_components/range-calendar';
import css from '../money.module.css';
import { DateField } from '../_components/date-field';

interface Expense {
  id: string;
  spentOn: string;
  category: string;
  description: string;
  netCents: number;
  vatRate: number;
  totalCents: number;
  paid: boolean;
  status: ExpenseStatus;
  dueOn: string | null;
  sentAt: string | null;
  paidOn: string | null;
  paidVia: ExpensePaidVia | null;
  receiptDocumentId: string | null;
  createdBy: string | null;
}

type StatusFilter = 'all' | 'unpaid' | 'late' | 'paid';
const inFilter = (e: Expense, f: StatusFilter) => (f === 'all' ? true : f === 'paid' ? e.status === 'paid' : f === 'late' ? e.status === 'late' : e.status !== 'paid');

interface ExpensesResponse {
  items: Expense[];
  hasAny: boolean;
  tiles: { yearCents: number; monthCents: number; unpaidCents: number; unpaidCount: number; lateCount: number };
}

const VAT_RATES = ['0.2', '0.09', '0'] as const;
const VAT_LABEL = { '0.2': 'vat20', '0.09': 'vat9', '0': 'vat0' } as const;
const EMPTY_CHIPS = ['rent', 'transport', 'marketing', 'bank_fees', 'accountant'] as const;

/** FR-MON-3: expenses excl. VAT; "this year" is the same figure as on Monthly P&L. */
export default function ExpensesPage() {
  const t = useTranslations('money');
  const tc = useTranslations('common');
  const params = useSearchParams();
  const router = useRouter();
  const locale = useLocale();
  const { day } = useAsOf();
  const { canEdit, readOnly } = useSession();
  const { money } = useFmt();
  const [range, setRange] = useDayRange<MonthPreset>(monthPreset, 'this_year');
  const [newOpen, setNewOpen] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const setSelected = (e: Expense | null) => setSelectedId(e?.id ?? null);
  const editable = canEdit('expenses') && !readOnly;
  useEffect(() => {
    if (params.get('new') === '1' && editable) setNewOpen('marketing');
  }, [params, editable]);

  const query = qs(rangeQuery(range));
  const q = useQuery({ queryKey: ['money', 'expenses', query], queryFn: () => api.get<ExpensesResponse>(`/money/expenses${query}`), placeholderData: keepPreviousData });
  const unpay = useAction((id: string) => api.post(`/money/expenses/${id}/paid/undo`), { success: t('expenses.detail.markedUnpaid'), errorToast: true });
  const markPaid = useAction((v: { id: string; paidOn: string; paidVia: ExpensePaidVia }) => api.post(`/money/expenses/${v.id}/paid`, { paidOn: v.paidOn, paidVia: v.paidVia }).then(() => v.id), {
    success: t('expenses.detail.markedPaid'),
    successAction: (id) => ({ label: tc('undo'), onClick: () => unpay.mutate(id) }),
    onDone: () => setSelected(null),
  });
  const sendToPay = useAction((id: string) => api.post(`/money/expenses/${id}/send-to-pay`), { success: t('expenses.detail.sentToPay'), onDone: () => setSelected(null) });

  const catLabel = (c: string) => (t.has(`categories.${c}`) ? t(`categories.${c}`) : c);
  const label = monthRangeLabel(range.from, range.to, locale);
  const monthLong = new Intl.DateTimeFormat(locale === 'bg' ? 'bg-BG' : locale === 'he' ? 'he-IL' : 'en-GB', { month: 'long' }).format(new Date(`${day}T12:00:00`));
  const monthNow = monthLong.charAt(0).toUpperCase() + monthLong.slice(1);
  const csvHref = (r: { from: string; to: string }) => `/api/money/expenses/export.csv${qs(rangeQuery(r))}`;
  const printPdf = usePdfReport();

  const columns: Column<Expense>[] = [
    { key: 'month', header: t('cols.month'), type: 'date', render: (e) => <bdi>{monthName(e.spentOn, locale)}</bdi> },
    {
      key: 'description',
      header: t('cols.description'),
      render: (e) => (
        <span className={css.cell2}>
          <Trunc max={360}>{e.description}</Trunc>
          {!e.receiptDocumentId && <span className={css.noReceipt}>{t('expenses.noReceipt')}</span>}
        </span>
      ),
    },
    { key: 'category', header: t('cols.category'), render: (e) => catLabel(e.category) },
    { key: 'status', header: t('cols.status'), type: 'status', render: (e) => <ExpenseStatusCell e={e} /> },
    { key: 'amount', header: t('cols.amountExclVat'), type: 'amount', render: (e) => <bdi>{money(e.netCents)}</bdi> },
  ];

  const d = q.data;
  if (!d) return <PageState query={q} />;
  const all = d.items;
  const rows = all.filter((e) => inFilter(e, filter));
  const tiles = d.tiles;
  const selected = all.find((e) => e.id === selectedId) ?? null;
  const filterChips = (
    <Chips
      fill={false}
      label={t('expenses.filter.label')}
      value={filter}
      onChange={setFilter}
      options={(['all', 'unpaid', 'late', 'paid'] as const).map((f) => ({ value: f, label: t(`expenses.filter.${f}`), count: all.filter((e) => inFilter(e, f)).length }))}
    />
  );
  const unpaidSub = tiles.unpaidCount ? (
    <>
      {t('expenses.unpaidSub', { n: tiles.unpaidCount })}
      {tiles.lateCount > 0 && (
        <>
          {' · '}
          <span className={css.bad}>{t('expenses.lateCount', { n: tiles.lateCount })}</span>
        </>
      )}
    </>
  ) : undefined;
  const total = rows.reduce((a, e) => a + e.netCents, 0);
  const newBtn = editable ? (
    <Button size="sm" variant="primary" icon={Plus} onClick={() => setNewOpen('marketing')}>
      {t('expenses.new')}
    </Button>
  ) : null;
  const sheets = (
    <>
      <NewExpenseSheet category={newOpen} onClose={() => {
        setNewOpen(null);
        if (params.get('new')) router.replace('/money/expenses');
      }} />
      <ExportSheet open={exportOpen} onClose={() => setExportOpen(false)} csvHref={csvHref} onPdf={printPdf} />
      <DetailSheet expense={selected} onClose={() => setSelected(null)} editable={editable} markPaid={markPaid} sendToPay={sendToPay} catLabel={catLabel} />
    </>
  );

  // First use: nothing recorded yet.
  if (!d.hasAny) {
    return (
      <div className="page">
        <PageHeader crumbs={[{ label: tc('nav.expenses') }]} kicker={t('expenses.kickerEmpty')} title={tc('nav.expenses')} actions={newBtn} />
        <Card>
          <EmptyState
            icon={FileText}
            title={t('expenses.empty.title')}
            text={t('expenses.empty.text')}
            action={
              editable ? (
                <div className={css.emptyAction}>
                  <Button variant="primary" icon={Plus} onClick={() => setNewOpen('marketing')}>
                    {t('expenses.empty.first')}
                  </Button>
                  <div className={css.emptyChips}>
                    {EMPTY_CHIPS.map((c) => (
                      <button key={c} type="button" className="an-chip" onClick={() => setNewOpen(c)}>
                        {catLabel(c)}
                      </button>
                    ))}
                  </div>
                </div>
              ) : undefined
            }
          />
        </Card>
        {sheets}
      </div>
    );
  }

  const exportMenu = (
    <MenuButton
      trigger={({ open, toggle, ref }) => (
        <button ref={ref} type="button" className="an-btn secondary sm" aria-expanded={open} aria-haspopup="menu" onClick={toggle}>
          <Icon as={DownloadSimple} size="sm" />
          {t('expenses.export')}
          <Icon as={CaretDown} size="sm" />
        </button>
      )}
      items={[
        { key: 'csv', label: t('expenses.exportCsv'), detail: t('expenses.exportCsvSub'), onSelect: () => (window.location.href = csvHref(range)) },
        { key: 'pdf', label: t('expenses.exportPdf'), detail: t('expenses.exportPdfSub'), onSelect: () => printPdf(range) },
        { key: 'custom', label: t('expenses.exportCustom'), detail: t('expenses.exportCustomSub'), onSelect: () => setExportOpen(true) },
      ]}
    />
  );
  const monthSub = tiles.monthCents ? t('expenses.monthSoFar', { month: monthNow }) : t('expenses.monthNone', { month: locale === 'en' ? monthNow : monthLong });
  const extra = range.preset === 'custom' ? [{ value: range.preset, label: t('period.customChip', { range: label }) }] : [];

  return (
    <div className="page">
      <PageHeader
        crumbs={[{ label: tc('nav.expenses') }]}
        kicker={<span className="only-wide">{t('expenses.kicker', { range: label })}</span>}
        title={tc('nav.expenses')}
        actions={
          <span className="only-wide row">
            <MonthRangeCalendar value={range} onChange={setRange} />
            {exportMenu}
            {newBtn}
          </span>
        }
      />

      {/* Desktop and tablet */}
      <div className="only-wide stack">
        <div className="kpis" style={{ ['--n' as string]: 3 }}>
          <KpiTile label={t('expenses.thisYear')} value={money(tiles.yearCents, true)} sub={t('expenses.thisYearSub')} />
          <KpiTile label={t('expenses.thisMonth')} value={money(tiles.monthCents, true)} sub={monthSub} />
          <KpiTile label={t('expenses.unpaid')} value={money(tiles.unpaidCents, true)} sub={unpaidSub} />
        </div>
        {filterChips}
        <Card flush>
          {q.error ? (
            <LoadError error={q.error} onRetry={() => q.refetch()} />
          ) : (
            <Table columns={columns} rows={rows} rowKey={(e) => e.id} onRow={setSelected} empty={<span className="muted">{filter === 'all' ? t('expenses.none', { range: label }) : t('expenses.noneFilter', { range: label })}</span>} picker={{ id: 'expenses', locked: ['description', 'status', 'amount'], priority: ['month', 'category'] }} />
          )}
          <div className={css.foot}>{t('expenses.footer', { n: rows.length, amount: money(total), range: label })}</div>
        </Card>
      </div>

      {/* Phone */}
      <div className="only-phone stack">
        <div className={css.pair}>
          <KpiTile label={t('expenses.thisYearPhone')} value={money(tiles.yearCents, true)} sub={t('expenses.thisYearSubPhone')} />
          <KpiTile label={t('expenses.thisMonth')} value={money(tiles.monthCents, true)} sub={tiles.monthCents ? t('expenses.monthSoFar', { month: monthNow }) : t('expenses.monthNonePhone', { month: locale === 'en' ? monthNow : monthLong })} />
        </div>
        <Chips
          fill={false}
          label={t('period.label')}
          value={range.preset}
          onChange={(v) => v !== 'custom' && setRange(monthPreset(v as Exclude<MonthPreset, 'custom'>))}
          options={[...(['this_year', 'this_month', 'last_12_months', 'last_year'] as const).map((p) => ({ value: p as MonthPreset, label: t(`period.${p}`) })), ...extra]}
        />
        {tiles.unpaidCount > 0 && <KpiTile label={t('expenses.unpaid')} value={money(tiles.unpaidCents, true)} sub={unpaidSub} />}
        {filterChips}
        {q.error ? (
          <LoadError error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length ? (
          <div className="list-cards">
            {rows.map((e) => (
              <ListCard key={e.id} title={e.description} amount={money(e.netCents)} sub={`${monthName(e.spentOn, locale)} · ${catLabel(e.category)}`} status={<ExpenseStatusCell e={e} />} onClick={() => setSelected(e)} />
            ))}
          </div>
        ) : (
          <div className={`${css.box} ${css.center}`}>
            <span className="muted">{filter === 'all' ? t('expenses.none', { range: label }) : t('expenses.noneFilter', { range: label })}</span>
          </div>
        )}
        <span className={css.small}>{t('expenses.footerPhone', { n: rows.length, amount: money(total), range: label })}</span>
        <Button block icon={DownloadSimple} keep onClick={() => setExportOpen(true)}>
          {t('expenses.exportPhone')}
        </Button>
        {editable && (
          <Button block variant="primary" icon={Plus} onClick={() => setNewOpen('marketing')}>
            {t('expenses.new')}
          </Button>
        )}
      </div>
      {sheets}
    </div>
  );
}

/* ---------- Status: the pill, and under it the due date, when it was sent or how it was paid ---------- */

function ExpenseStatusCell({ e }: { e: Expense }) {
  const t = useTranslations('money');
  const { date } = useFmt();
  const line =
    e.status === 'to_pay'
      ? e.dueOn && t('expenses.statusLine.due', { date: date(e.dueOn) })
      : e.status === 'late'
        ? e.dueOn && t('expenses.statusLine.wasDue', { date: date(e.dueOn) })
        : e.status === 'sent'
          ? e.sentAt && t('expenses.statusLine.sent', { date: date(e.sentAt) })
          : e.paidOn && (e.paidVia ? t('expenses.statusLine.paid', { date: date(e.paidOn), via: t(`expenses.viaLine.${e.paidVia}`) }) : date(e.paidOn));
  return (
    <span className={css.cell2}>
      <Pill tone={EXPENSE_STATUS_TONE[e.status]}>{t(`expenses.status.${e.status}`)}</Pill>
      {line && <span className={css.small}>{line}</span>}
    </span>
  );
}

/* ---------- PDF: a printable report (the browser saves it as PDF) ---------- */

function usePdfReport() {
  const t = useTranslations('money');
  const locale = useLocale();
  const { me } = useSession();
  const { money, date } = useFmt();
  return async (r: { from: string; to: string }) => {
    const w = window.open('', '_blank');
    if (!w) return;
    const data = await api.get<ExpensesResponse>(`/money/expenses${qs(rangeQuery(r))}`);
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    const cat = (c: string) => (t.has(`categories.${c}`) ? t(`categories.${c}`) : c);
    const rows = [...data.items].sort((a, b) => a.spentOn.localeCompare(b.spentOn));
    const total = rows.reduce((a, e) => a + e.netCents, 0);
    const range = dayRangeLabel(r.from, r.to, locale);
    const dir = locale === 'he' ? 'rtl' : 'ltr';
    // The report is a document: only the paper-* tokens, copied from the app so the values stay in one place.
    const cs = getComputedStyle(document.documentElement);
    const paper = ['bg', 'ink', 'muted', 'line'].map((k) => `--paper-${k}:${cs.getPropertyValue(`--paper-${k}`)}`).join(';');
    w.document.write(`<!doctype html><html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"><title>ANANDA · ${esc(t('expenses.report.title'))} · ${esc(range)}</title>
<style>:root{${paper}}body{font:14px/20px system-ui,-apple-system,"Segoe UI",Arial,sans-serif;background:var(--paper-bg);color:var(--paper-ink);margin:32px}h1{font-size:22px;line-height:28px;font-weight:400;margin:0 0 4px;letter-spacing:.08em}h2{font-size:14px;font-weight:500;margin:0 0 4px}p{color:var(--paper-muted);margin:0 0 20px;font-size:12px;line-height:16px}table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid var(--paper-line);text-align:start;vertical-align:top}th{font-weight:600;font-size:12px;color:var(--paper-muted)}td.r,th.r{text-align:end;white-space:nowrap;font-variant-numeric:tabular-nums}tfoot td{font-weight:600;border-top:2px solid var(--paper-ink);border-bottom:0}@page{margin:16mm}</style></head><body>
<h1>ANANDA</h1><h2>${esc(t('expenses.report.title'))} · ${esc(range)}</h2><p>${esc(t('expenses.report.generated', { date: date(isoDate()), name: me.user.name }))}</p>
<table><thead><tr><th>${esc(t('cols.month'))}</th><th>${esc(t('cols.description'))}</th><th>${esc(t('cols.category'))}</th><th class="r">${esc(t('cols.amountExclVat'))}</th></tr></thead><tbody>
${rows.map((e) => `<tr><td>${esc(date(e.spentOn))}</td><td>${esc(e.description)}</td><td>${esc(cat(e.category))}</td><td class="r">${esc(money(e.netCents))}</td></tr>`).join('')}
</tbody><tfoot><tr><td></td><td></td><td>${esc(t('expenses.report.total'))}</td><td class="r">${esc(money(total))}</td></tr></tfoot></table>
<script>window.onload=function(){window.print()}</script></body></html>`);
    w.document.close();
  };
}

/* ---------- New expense ---------- */

function NewExpenseSheet({ category: initial, onClose }: { category: string | null; onClose: () => void }) {
  const t = useTranslations('money');
  const tc = useTranslations('common');
  const { money, month } = useFmt();
  const { day } = useAsOf();
  const open = initial != null;
  const [spentOn, setSpentOn] = useState(day);
  const [category, setCategory] = useState<string>('marketing');
  const [description, setDescription] = useState('');
  const [net, setNet] = useState<number | null>(null);
  const [vat, setVat] = useState<(typeof VAT_RATES)[number]>('0.2');
  const [file, setFile] = useState<File | null>(null);
  const [missing, setMissing] = useState(false);
  const [alreadyPaid, setAlreadyPaid] = useState(true);
  const [paidVia, setPaidVia] = useState<ExpensePaidVia>('bank_transfer');
  const [dueOn, setDueOn] = useState('');
  const [key, setKey] = useState(0);
  useEffect(() => {
    if (!open) return;
    setAlreadyPaid(true);
    setPaidVia('bank_transfer');
    setDueOn('');
    setSpentOn(day);
    setCategory(initial ?? 'marketing');
    setDescription('');
    setNet(null);
    setVat('0.2');
    setFile(null);
    setMissing(false);
    setKey((k) => k + 1);
  }, [open, initial, day]);
  const save = useAction((fd: FormData) => api.post<{ id: string }>('/money/expenses', fd), { success: () => t('expenses.form.saved', { month: month(spentOn) }), successAction: { label: tc('view'), href: '/money/pnl' }, onDone: onClose });
  const vatCents = Math.round((net ?? 0) * Number(vat));
  const submit = () => {
    if (!net) {
      setMissing(true);
      return;
    }
    const fd = new FormData();
    fd.set('spentOn', spentOn);
    fd.set('category', category);
    fd.set('description', description.trim() || t(`categories.${category}`));
    fd.set('amountNetCents', String(net));
    fd.set('vatRate', vat);
    fd.set('paid', String(alreadyPaid));
    if (alreadyPaid) fd.set('paidVia', paidVia);
    else fd.set('dueOn', dueOn);
    if (file) fd.set('file', file);
    save.mutate(fd);
  };
  const f = save.fields;
  const dirty = !!description || net != null || !!file;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      dirty={dirty}
      title={t('expenses.new')}
      sub={
        <>
          <span className="only-wide">{t('expenses.form.sub')}</span>
          <span className="only-phone">{t('expenses.form.subPhone')}</span>
        </>
      }
      footer={
        <>
          <ActionError action={Object.keys(f).length ? undefined : save} />
          <Button variant="primary" block busy={save.busy} onClick={submit}>
            {t('expenses.form.save')}
          </Button>
        </>
      }
    >
      <div className={css.pair}>
        <DateField label={t('expenses.form.date')} value={spentOn} max={day} onChange={setSpentOn} error={f.spentOn} />
        <Select label={t('expenses.form.category')} value={category} onChange={(e) => setCategory(e.target.value)} options={EXPENSE_FORM_CATEGORIES.map((c) => ({ value: c, label: t(`categories.${c}`) }))} error={f.category} />
      </div>
      <TextField label={t('expenses.form.description')} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('expenses.form.descriptionPlaceholder')} error={f.description} maxLength={500} />
      <div className={css.pair}>
        <MoneyField
          key={key}
          label={t('expenses.form.amount')}
          cents={net}
          placeholder="0.00"
          onCents={(c) => {
            setNet(c);
            if (c) setMissing(false);
          }}
          error={missing ? t('expenses.form.amountError') : f.amountNetCents}
        />
        <Select label={t('expenses.form.vat')} value={vat} onChange={(e) => setVat(e.target.value as (typeof VAT_RATES)[number])} options={VAT_RATES.map((r) => ({ value: r, label: t(`expenses.form.${VAT_LABEL[r]}`) }))} />
      </div>
      <span className={css.small}>{net ? t.rich('expenses.form.totalLine', { net: money(net), vat: money(vatCents), total: money(net + vatCents), b: (c) => <b>{c}</b> }) : missing ? null : t('expenses.form.totalHint')}</span>
      <div className="an-field">
        <label>{t('expenses.form.receipt')}</label>
        <FileUpload file={file} status={file ? 'ready' : 'idle'} onPick={async (x) => setFile(await shrinkImage(x))} onRemove={() => setFile(null)} />
        {f.receipt && <span className="an-help error">{f.receipt}</span>}
      </div>
      <div className={css.box}>
        <div className={css.switchRow}>
          <span>
            <b>{t('expenses.form.alreadyPaid')}</b>
            <span className={css.small}>{alreadyPaid ? t('expenses.form.alreadyPaidOn') : t('expenses.form.alreadyPaidOff')}</span>
          </span>
          <Switch checked={alreadyPaid} onChange={setAlreadyPaid} label={t('expenses.form.alreadyPaid')} />
        </div>
      </div>
      {alreadyPaid ? (
        <Select label={t('expenses.form.paidBy')} value={paidVia} onChange={(e) => setPaidVia(e.target.value as ExpensePaidVia)} options={EXPENSE_PAID_VIA.map((v) => ({ value: v, label: t(`expenses.via.${v}`) }))} error={f.paidVia} />
      ) : (
        <DateField label={t('expenses.form.dueOn')} value={dueOn} min={spentOn} onChange={setDueOn} error={f.dueOn} />
      )}
    </Sheet>
  );
}

/* ---------- Export any date range ---------- */

function ExportSheet({ open, onClose, csvHref, onPdf }: { open: boolean; onClose: () => void; csvHref: (r: { from: string; to: string }) => string; onPdf: (r: { from: string; to: string }) => void }) {
  const t = useTranslations('money');
  const locale = useLocale();
  const { money } = useFmt();
  const { day } = useAsOf();
  const now = new Date(`${day}T12:00:00`);
  const y = now.getFullYear();
  const m = now.getMonth();
  const pad = (n: number) => String(n).padStart(2, '0');
  const quick: Record<string, [string, string]> = {
    this_month: [`${y}-${pad(m + 1)}-01`, day],
    last_month: [isoDate(new Date(y, m - 1, 1)), isoDate(new Date(y, m, 0))],
    this_year: [`${y}-01-01`, day],
    last_year: [`${y - 1}-01-01`, `${y - 1}-12-31`],
  };
  const [from, setFrom] = useState(quick.this_year[0]);
  const [to, setTo] = useState(day);
  const [fmt, setFmt] = useState<'csv' | 'pdf'>('csv');
  const bad = !from || !to || from > to;
  const r = { from, to };
  const q = useQuery({ queryKey: ['money', 'expenses', 'export', from, to], queryFn: () => api.get<ExpensesResponse>(`/money/expenses${qs(rangeQuery(r))}`), enabled: open && !bad });
  const items = q.data?.items ?? [];
  const current = Object.entries(quick).find(([, v]) => v[0] === from && v[1] === to)?.[0] ?? '';
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('expenses.exportPanel.title')}
      sub={t('expenses.exportPanel.sub')}
      footer={
        <Button
          variant="primary"
          block
          keep
          icon={DownloadSimple}
          disabled={bad || !items.length}
          onClick={() => {
            if (fmt === 'csv') window.location.href = csvHref(r);
            else onPdf(r);
            onClose();
          }}
        >
          {t('expenses.exportPanel.download', { format: fmt.toUpperCase() })}
        </Button>
      }
    >
      <div className={css.calChips}>
        {Object.keys(quick).map((k) => (
          <button key={k} type="button" className="an-chip" aria-pressed={current === k} onClick={() => ([setFrom, setTo] as const).forEach((s, i) => s(quick[k][i]))}>
            {t(`period.${k}`)}
          </button>
        ))}
      </div>
      <div className={css.pair}>
        <DateField label={t('expenses.exportPanel.from')} value={from} max={day} onChange={setFrom} />
        <DateField label={t('expenses.exportPanel.to')} value={to} max={day} onChange={setTo} error={from > to ? t('expenses.exportPanel.toAfterFrom') : undefined} />
      </div>
      <span className={css.sectionLabel}>{t('expenses.exportPanel.format')}</span>
      <Chips
        label={t('expenses.exportPanel.format')}
        value={fmt}
        onChange={setFmt}
        options={[
          { value: 'csv', label: t('expenses.exportPanel.csv') },
          { value: 'pdf', label: t('expenses.exportPanel.pdf') },
        ]}
      />
      <div className={css.box}>
      <Totals
        lines={[
          [t('expenses.exportPanel.period'), bad ? '—' : dayRangeLabel(from, to, locale)],
          [t('expenses.exportPanel.lines'), String(items.length)],
        ]}
        big={[t('expenses.exportPanel.total'), money(items.reduce((a, e) => a + e.netCents, 0))]}
      />
      </div>
      <span className={css.small}>{t('expenses.exportPanel.note')}</span>
    </Sheet>
  );
}

/* ---------- One expense ---------- */

function DetailSheet({
  expense,
  onClose,
  editable,
  markPaid,
  sendToPay,
  catLabel,
}: {
  expense: Expense | null;
  onClose: () => void;
  editable: boolean;
  markPaid: ReturnType<typeof useAction<{ id: string; paidOn: string; paidVia: ExpensePaidVia }>>;
  sendToPay: ReturnType<typeof useAction<string>>;
  catLabel: (c: string) => string;
}) {
  const t = useTranslations('money');
  const locale = useLocale();
  const { money } = useFmt();
  const { day } = useAsOf();
  const e = expense;
  const [paidOn, setPaidOn] = useState(day);
  const [paidVia, setPaidVia] = useState<ExpensePaidVia>('bank_transfer');
  useEffect(() => {
    if (!e) return;
    setPaidOn(day);
    setPaidVia('bank_transfer');
  }, [e?.id, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = editable && !!e && !e.paid;
  return (
    <Sheet
      open={!!e}
      onClose={onClose}
      title={e?.description ?? ''}
      sub={e ? `${catLabel(e.category)} · ${monthName(e.spentOn, locale)}` : undefined}
      footer={
        e &&
        (open ? (
          <div className={css.footStack}>
            <ActionError action={markPaid.error ? markPaid : sendToPay} />
            <Button variant="primary" block icon={Check} busy={markPaid.busy} onClick={() => markPaid.mutate({ id: e.id, paidOn, paidVia })}>
              {t('expenses.detail.markPaid')}
            </Button>
            {!e.sentAt && (
              <Button block icon={EnvelopeSimple} busy={sendToPay.busy} onClick={() => sendToPay.mutate(e.id)}>
                {t('expenses.detail.sendToPay')}
              </Button>
            )}
            <span className={css.small}>{e.sentAt ? t('expenses.detail.noteSent') : t('expenses.detail.note')}</span>
          </div>
        ) : (
          <Button block onClick={onClose}>
            {t('expenses.detail.close')}
          </Button>
        ))
      }
    >
      {e && (
        <>
          <ExpenseStatusCell e={e} />
          <Totals
            lines={[
              [t('cols.amountExclVat'), money(e.netCents)],
              [t('expenses.detail.vatLine', { rate: Math.round(Number(e.vatRate) * 100) }), money(e.totalCents - e.netCents)],
            ]}
            big={[t('expenses.detail.totalInclVat'), money(e.totalCents)]}
          />
          <KeyValue
            items={[
              [
                t('expenses.detail.receipt'),
                e.receiptDocumentId ? (
                  <a href={`/api/documents/${e.receiptDocumentId}/file`} target="_blank" rel="noreferrer">
                    {t('expenses.detail.viewReceipt')}
                  </a>
                ) : (
                  <span className={css.noReceipt}>{t('expenses.noReceipt')}</span>
                ),
              ],
              [t('expenses.detail.addedBy'), e.createdBy ?? '—'],
            ]}
          />
          {open && (
            <div className={css.pair}>
              <DateField label={t('expenses.detail.datePaid')} value={paidOn} max={day} onChange={setPaidOn} error={markPaid.fields.paidOn} />
              <Select label={t('expenses.detail.paidBy')} value={paidVia} onChange={(ev) => setPaidVia(ev.target.value as ExpensePaidVia)} options={EXPENSE_PAID_VIA.map((v) => ({ value: v, label: t(`expenses.via.${v}`) }))} error={markPaid.fields.paidVia} />
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
