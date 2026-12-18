import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Field,
  Input,
  KeyValue,
  Modal,
  PageHeader,
  Pagination,
  SearchField,
  Select,
  StatCard,
  Tabs,
  Textarea,
  useToast,
} from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { ActiveBadge, AsyncBlock, StatusBadge } from '../components/common';
import { useDebounced } from '../lib/hooks';
import { formatDate, formatDateTime, formatMoney, formatNumber, fromMinor, todayInput, monthStartInput, toMinor } from '../lib/format';
import { useBranchOptions } from '../lib/branches';
import { branchQuery, useUi } from '../store/ui';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: string;
  parentId: string;
  isPostable: boolean;
  isActive: boolean;
  isSystem: boolean;
}

interface JournalLine {
  accountId: string;
  accountCode: string;
  accountName: string;
  debitMinor: number;
  creditMinor: number;
  description: string;
}

interface JournalRow {
  id: string;
  entryNo: string;
  date: string;
  description: string;
  branchId: string;
  sourceType: string;
  sourceId: string;
  lines: JournalLine[];
  totalDebitMinor: number;
  totalCreditMinor: number;
  status: string;
  reversalOf: string;
  reversedBy: string;
  createdByName: string;
  postedAt: string;
}

interface VoucherRow {
  id: string;
  voucherNo: string;
  type: string;
  date: string;
  amountMinor: number;
  description: string;
  reference: string;
  journalEntryId: string;
  createdByName: string;
  createdAt: string;
}

interface TrialRow {
  accountId: string;
  code: string;
  name: string;
  type: string;
  debitMinor: number;
  creditMinor: number;
}

interface TrialBalance {
  rows: TrialRow[];
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
}

interface StatementLine {
  accountId: string;
  code: string;
  name: string;
  amountMinor: number;
}

interface IncomeStatement {
  from: string;
  to: string;
  revenue: StatementLine[];
  expenses: StatementLine[];
  totalRevenue: number;
  totalExpenses: number;
  grossProfit: number;
  netIncome: number;
}

interface BalanceSheetLine {
  accountId: string;
  code: string;
  name: string;
  type: string;
  debit: number;
  credit: number;
}

interface BalanceSheet {
  asOf: string;
  assets: BalanceSheetLine[];
  liabilities: BalanceSheetLine[];
  equity: BalanceSheetLine[];
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  retainedEarningsCurrent: number;
  totalLiabilitiesAndEquity: number;
  balanced: boolean;
  revenueNet: number;
  expenseTotal: number;
}

interface CashFlow {
  from: string;
  to: string;
  openingCashMinor: number;
  closingCashMinor: number;
  netChangeMinor: number;
  bySource: Array<{ sourceType: string; inflow: number; outflow: number; net: number }>;
}

interface LedgerRow {
  entryId: string;
  entryNo: string;
  date: string;
  description: string;
  sourceType: string;
  debitMinor: number;
  creditMinor: number;
  balanceMinor: number;
}

interface GeneralLedger {
  account: { id: string; code: string; name: string; type: string };
  openingBalanceMinor: number;
  closingBalanceMinor: number;
  rows: LedgerRow[];
}

interface PeriodRow {
  _id: string;
  year: number;
  month: number;
  startDate: string;
  endDate: string;
  status: string;
  closedAt?: string | null;
  note?: string;
}

const ACCOUNT_TYPES: Record<string, string> = {
  asset: 'أصول',
  liability: 'التزامات',
  equity: 'حقوق ملكية',
  revenue: 'إيرادات',
  expense: 'مصروفات',
};

const VOUCHER_TYPES: Record<string, string> = {
  receipt: 'سند قبض',
  payment: 'سند صرف',
  expense: 'سند مصروف',
};

export function AccountingPage() {
  const [tab, setTab] = useState('journal');
  return (
    <div className="page-stack">
      <PageHeader title="المحاسبة" subtitle="دليل الحسابات، قيود اليومية المزدوجة، السندات، القوائم المالية، وإقفال الفترات" />
      <Tabs
        items={[
          { key: 'journal', label: 'قيود اليومية' },
          { key: 'vouchers', label: 'السندات' },
          { key: 'accounts', label: 'دليل الحسابات' },
          { key: 'reports', label: 'القوائم المالية' },
          { key: 'periods', label: 'الفترات المالية' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'journal' ? <JournalTab /> : null}
      {tab === 'vouchers' ? <VouchersTab /> : null}
      {tab === 'accounts' ? <AccountsTab /> : null}
      {tab === 'reports' ? <ReportsTab /> : null}
      {tab === 'periods' ? <PeriodsTab /> : null}
    </div>
  );
}

function useAccounts(enabled = true) {
  return useQuery({
    queryKey: ['accounts'],
    queryFn: () => api.get<AccountRow[]>('/accounting/accounts'),
    staleTime: 30_000,
    enabled,
  });
}

function useInvalidateAccounting() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['accounts'] });
    void queryClient.invalidateQueries({ queryKey: ['journal'] });
    void queryClient.invalidateQueries({ queryKey: ['vouchers'] });
    void queryClient.invalidateQueries({ queryKey: ['trial-balance'] });
    void queryClient.invalidateQueries({ queryKey: ['income-statement'] });
    void queryClient.invalidateQueries({ queryKey: ['balance-sheet'] });
    void queryClient.invalidateQueries({ queryKey: ['cash-flow'] });
    void queryClient.invalidateQueries({ queryKey: ['general-ledger'] });
    void queryClient.invalidateQueries({ queryKey: ['periods'] });
  };
}

// ---------------------------------------------------------------------------
// قيود اليومية
// ---------------------------------------------------------------------------

function JournalTab() {
  const toast = useToast();
  const hasPermission = useAuth((state) => state.hasPermission);
  const branchId = useUi((state) => state.branchId);
  const invalidate = useInvalidateAccounting();
  const canPost = hasPermission('accounting.post');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [sourceType, setSourceType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [detail, setDetail] = useState<JournalRow | null>(null);
  const [reversing, setReversing] = useState<JournalRow | null>(null);

  const query = useQuery({
    queryKey: ['journal', page, debouncedSearch, sourceType, from, to, branchId],
    queryFn: () =>
      api.get<Paginated<JournalRow>>('/accounting/journal', {
        ...branchQuery({
          page,
          pageSize: 15,
          search: debouncedSearch || undefined,
          sourceType: sourceType.trim() || undefined,
          from: from || undefined,
          to: to || undefined,
        }),
      }),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث برقم القيد أو الوصف…" />
          <Input value={sourceType} onChange={(event) => { setSourceType(event.target.value); setPage(1); }} placeholder="المصدر (مثال: sale)" dir="ltr" style={{ width: 160 }} />
          <Input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} aria-label="من تاريخ" style={{ width: 145 }} />
          <Input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} aria-label="إلى تاريخ" style={{ width: 145 }} />
          <div className="toolbar__spacer" />
          {canPost ? <Button onClick={() => setCreateOpen(true)}>قيد يومية يدوي</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<JournalRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetail(row)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد قيود مطابقة</div>}
            columns={[
              { key: 'entryNo', header: 'رقم القيد', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.entryNo}</span> },
              { key: 'date', header: 'التاريخ', render: (row) => formatDate(row.date) },
              { key: 'description', header: 'الوصف', render: (row) => <span>{row.description}{row.reversalOf ? <Badge tone="warning">عكسي</Badge> : null}</span> },
              { key: 'sourceType', header: 'المصدر', render: (row) => <Badge tone="neutral">{row.sourceType || 'manual'}</Badge> },
              { key: 'lines', header: 'السطور', align: 'center', render: (row) => formatNumber(row.lines.length) },
              { key: 'totalDebitMinor', header: 'مدين', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalDebitMinor)}</span> },
              { key: 'totalCreditMinor', header: 'دائن', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalCreditMinor)}</span> },
              { key: 'status', header: 'الحالة', render: (row) => <Badge tone={row.reversedBy ? 'warning' : row.status === 'posted' ? 'success' : 'neutral'}>{row.reversedBy ? 'معكوس' : row.status === 'posted' ? 'مُرحَّل' : row.status}</Badge> },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <ManualJournalModal
          onClose={() => setCreateOpen(false)}
          onDone={() => {
            setCreateOpen(false);
            invalidate();
            toast.success('تم ترحيل القيد المحاسبي');
          }}
        />
      ) : null}

      {detail ? (
        <Modal
          open
          onClose={() => setDetail(null)}
          title={`قيد يومية ${detail.entryNo}`}
          size="xl"
          footer={
            <>
              {canPost && !detail.reversedBy && !detail.reversalOf && detail.status === 'posted' ? (
                <Button variant="danger" onClick={() => { const entry = detail; setDetail(null); setReversing(entry); }}>عكس القيد</Button>
              ) : null}
              <Button variant="secondary" onClick={() => setDetail(null)}>إغلاق</Button>
            </>
          }
        >
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="التاريخ">{formatDate(detail.date)}</KeyValue>
              <KeyValue label="الوصف">{detail.description}</KeyValue>
              <KeyValue label="المصدر"><Badge tone="neutral">{detail.sourceType || 'manual'}</Badge></KeyValue>
              <KeyValue label="الحالة">{detail.reversedBy ? 'معكوس بقيد عكسي' : detail.status === 'posted' ? 'مُرحَّل' : detail.status}</KeyValue>
              <KeyValue label="أنشأه">{detail.createdByName || '—'}</KeyValue>
              <KeyValue label="وقت الترحيل">{formatDateTime(detail.postedAt)}</KeyValue>
            </div>
            <DataTable<JournalLine>
              rows={detail.lines}
              rowKey={(row) => `${row.accountId}-${row.debitMinor}-${row.creditMinor}-${row.description}`}
              dense
              columns={[
                { key: 'account', header: 'الحساب', render: (row) => <span><span className="ltr erp-muted">{row.accountCode}</span> {row.accountName}</span> },
                { key: 'description', header: 'البيان', render: (row) => row.description || '—' },
                { key: 'debitMinor', header: 'مدين', align: 'end', render: (row) => <span className="num">{row.debitMinor ? formatMoney(row.debitMinor) : '—'}</span> },
                { key: 'creditMinor', header: 'دائن', align: 'end', render: (row) => <span className="num">{row.creditMinor ? formatMoney(row.creditMinor) : '—'}</span> },
              ]}
              footer={
                <tr>
                  <td colSpan={2} style={{ fontWeight: 800 }}>الإجمالي</td>
                  <td className="num" style={{ textAlign: 'end', fontWeight: 800 }}>{formatMoney(detail.totalDebitMinor)}</td>
                  <td className="num" style={{ textAlign: 'end', fontWeight: 800 }}>{formatMoney(detail.totalCreditMinor)}</td>
                </tr>
              }
            />
          </div>
        </Modal>
      ) : null}

      {reversing ? (
        <ReverseJournalModal
          entry={reversing}
          onClose={() => setReversing(null)}
          onDone={() => {
            setReversing(null);
            invalidate();
            toast.success('تم إنشاء القيد العكسي');
          }}
        />
      ) : null}
    </div>
  );
}

function ReverseJournalModal({ entry, onClose, onDone }: { entry: JournalRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: () => api.post(`/accounting/journal/${entry.id}/reverse`, { reason: reason.trim() }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`عكس القيد ${entry.entryNo}`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>تراجع</Button>
          <Button
            variant="danger"
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (reason.trim().length < 3) { setError('سبب العكس مطلوب'); return; }
              mutation.mutate();
            }}
          >
            تأكيد العكس
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <p style={{ margin: 0 }}>القيد المُرحَّل لا يُعدَّل ولا يُحذف؛ يُنشأ قيد عكسي جديد بنفس السطور مع عكس المدين والدائن.</p>
        <Field label="سبب العكس" required><Textarea value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

interface DraftJournalLine {
  key: string;
  accountId: string;
  debit: string;
  credit: string;
  description: string;
}

function ManualJournalModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const accountsQuery = useAccounts();
  const branchOptions = useBranchOptions();
  const defaultBranch = useUi((state) => state.branchId);
  const accounts = (accountsQuery.data ?? []).filter((account) => account.isActive && account.isPostable);
  const [date, setDate] = useState(todayInput());
  const [description, setDescription] = useState('');
  const [branchId, setBranchId] = useState(defaultBranch || '');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [lines, setLines] = useState<DraftJournalLine[]>([
    { key: 'l1', accountId: '', debit: '', credit: '', description: '' },
    { key: 'l2', accountId: '', debit: '', credit: '', description: '' },
  ]);
  const [error, setError] = useState('');

  const totalDebit = lines.reduce((sum, line) => sum + toMinor(line.debit), 0);
  const totalCredit = lines.reduce((sum, line) => sum + toMinor(line.credit), 0);
  const diff = totalDebit - totalCredit;

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/accounting/journal', {
        date,
        description: description.trim(),
        branchId: branchId || undefined,
        lines: lines.map((line) => ({
          accountId: line.accountId,
          debitMinor: toMinor(line.debit),
          creditMinor: toMinor(line.credit),
          description: line.description.trim() || undefined,
        })),
        idempotencyKey: idempotencyKey.trim() || undefined,
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  const update = (key: string, patch: Partial<DraftJournalLine>) =>
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const submit = () => {
    setError('');
    if (!date) { setError('التاريخ مطلوب'); return; }
    if (description.trim().length < 3) { setError('وصف القيد مطلوب'); return; }
    if (lines.length < 2) { setError('القيد يحتاج سطرين على الأقل'); return; }
    for (const line of lines) {
      if (!line.accountId) { setError('اختر الحساب لكل سطر'); return; }
      const d = toMinor(line.debit);
      const c = toMinor(line.credit);
      if (d < 0 || c < 0) { setError('المبالغ لا يمكن أن تكون سالبة'); return; }
      if (d === 0 && c === 0) { setError('كل سطر يجب أن يحتوي مبلغاً مديناً أو دائناً'); return; }
      if (d > 0 && c > 0) { setError('لا يمكن أن يكون السطر مديناً ودائناً في الوقت نفسه'); return; }
    }
    if (totalDebit !== totalCredit) { setError(`القيد غير متوازن: فرق ${formatMoney(diff)}`); return; }
    if (totalDebit === 0) { setError('إجمالي القيد يجب أن يكون أكبر من صفر'); return; }
    mutation.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="قيد يومية يدوي"
      size="xl"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} onClick={submit}>ترحيل القيد</Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-3">
          <Field label="تاريخ القيد" required><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
          <Field label="الفرع (اختياري)">
            <Select value={branchId} onChange={(event) => setBranchId(event.target.value)} options={branchOptions} placeholder="قيد عام بدون فرع" />
          </Field>
          <Field label="مفتاح عدم التكرار (اختياري)" hint="لمنع ترحيل القيد مرتين عند إعادة الإرسال">
            <Input value={idempotencyKey} onChange={(event) => setIdempotencyKey(event.target.value)} dir="ltr" />
          </Field>
        </div>
        <Field label="وصف القيد" required><Input value={description} onChange={(event) => setDescription(event.target.value)} placeholder="مثال: إثبات مصروفات إيجار شهر…" /></Field>

        <div className="erp-table-wrap">
          <table className="erp-table erp-table--dense">
            <thead>
              <tr>
                <th style={{ minWidth: 220 }}>الحساب</th>
                <th>البيان</th>
                <th style={{ width: 140 }}>مدين (ج.م)</th>
                <th style={{ width: 140 }}>دائن (ج.م)</th>
                <th style={{ width: 50 }} />
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.key}>
                  <td>
                    <Select
                      value={line.accountId}
                      onChange={(event) => update(line.key, { accountId: event.target.value })}
                      placeholder="اختر الحساب"
                      options={accounts.map((account) => ({ value: account.id, label: `${account.code} — ${account.name}` }))}
                    />
                  </td>
                  <td><Input value={line.description} onChange={(event) => update(line.key, { description: event.target.value })} /></td>
                  <td>
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      value={line.debit}
                      onChange={(event) => update(line.key, { debit: event.target.value, credit: event.target.value ? '' : line.credit })}
                    />
                  </td>
                  <td>
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      value={line.credit}
                      onChange={(event) => update(line.key, { credit: event.target.value, debit: event.target.value ? '' : line.debit })}
                    />
                  </td>
                  <td>
                    <Button size="sm" variant="ghost" disabled={lines.length <= 2} onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}>×</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Button size="sm" variant="secondary" onClick={() => setLines((current) => [...current, { key: `l-${Date.now()}`, accountId: '', debit: '', credit: '', description: '' }])}>إضافة سطر</Button>
          <div className="totals-panel" style={{ marginInlineStart: 0, width: 360, maxWidth: '100%' }}>
            <div className="totals-panel__row"><span>إجمالي المدين</span><span className="num">{formatMoney(totalDebit)}</span></div>
            <div className="totals-panel__row"><span>إجمالي الدائن</span><span className="num">{formatMoney(totalCredit)}</span></div>
            <div className="totals-panel__row totals-panel__row--grand">
              <span>الفرق</span>
              <span className="num" style={{ color: diff === 0 ? 'var(--erp-success)' : 'var(--erp-danger)' }}>{formatMoney(diff)}</span>
            </div>
          </div>
        </div>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// السندات
// ---------------------------------------------------------------------------

function VouchersTab() {
  const toast = useToast();
  const hasPermission = useAuth((state) => state.hasPermission);
  const invalidate = useInvalidateAccounting();
  const canPost = hasPermission('accounting.post');
  const [page, setPage] = useState(1);
  const [type, setType] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  const query = useQuery({
    queryKey: ['vouchers', page, type],
    queryFn: () => api.get<Paginated<VoucherRow>>('/accounting/vouchers', { page, pageSize: 15, type: type || undefined }),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select
            value={type}
            onChange={(event) => { setType(event.target.value); setPage(1); }}
            placeholder="كل الأنواع"
            options={Object.entries(VOUCHER_TYPES).map(([value, label]) => ({ value, label }))}
          />
          <div className="toolbar__spacer" />
          {canPost ? <Button onClick={() => setCreateOpen(true)}>سند جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<VoucherRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد سندات</div>}
            columns={[
              { key: 'voucherNo', header: 'رقم السند', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.voucherNo}</span> },
              { key: 'type', header: 'النوع', render: (row) => <Badge tone={row.type === 'receipt' ? 'success' : row.type === 'expense' ? 'warning' : 'info'}>{VOUCHER_TYPES[row.type] ?? row.type}</Badge> },
              { key: 'date', header: 'التاريخ', render: (row) => formatDate(row.date) },
              { key: 'description', header: 'البيان', render: (row) => row.description },
              { key: 'reference', header: 'المرجع', render: (row) => <span className="ltr">{row.reference || '—'}</span> },
              { key: 'amountMinor', header: 'المبلغ', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.amountMinor)}</span> },
              { key: 'createdByName', header: 'أنشأه', render: (row) => row.createdByName || '—' },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <VoucherModal
          onClose={() => setCreateOpen(false)}
          onDone={() => {
            setCreateOpen(false);
            invalidate();
            toast.success('تم إنشاء السند وترحيل قيده');
          }}
        />
      ) : null}
    </div>
  );
}

function VoucherModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const accountsQuery = useAccounts();
  const branchOptions = useBranchOptions();
  const defaultBranch = useUi((state) => state.branchId);
  const accounts = (accountsQuery.data ?? []).filter((account) => account.isActive && account.isPostable);
  const [type, setType] = useState<'receipt' | 'payment' | 'expense'>('expense');
  const [date, setDate] = useState(todayInput());
  const [branchId, setBranchId] = useState(defaultBranch || '');
  const [amount, setAmount] = useState('');
  const [cashAccountId, setCashAccountId] = useState('');
  const [counterAccountId, setCounterAccountId] = useState('');
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/accounting/vouchers', {
        date,
        type,
        branchId: branchId || undefined,
        amountMinor: toMinor(amount),
        cashAccountId,
        counterAccountId,
        description: description.trim(),
        reference: reference.trim() || undefined,
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  const submit = () => {
    setError('');
    if (!date) { setError('التاريخ مطلوب'); return; }
    if (toMinor(amount) <= 0) { setError('المبلغ يجب أن يكون أكبر من صفر'); return; }
    if (!cashAccountId) { setError('اختر حساب الخزينة/البنك'); return; }
    if (!counterAccountId) { setError('اختر الحساب المقابل'); return; }
    if (cashAccountId === counterAccountId) { setError('لا يمكن أن يكون الحساب المقابل هو حساب الخزينة نفسه'); return; }
    if (description.trim().length < 3) { setError('بيان السند مطلوب'); return; }
    mutation.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="سند جديد"
      size="lg"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} onClick={submit}>حفظ وترحيل السند</Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-3">
          <Field label="نوع السند" required>
            <Select
              value={type}
              onChange={(event) => setType(event.target.value as 'receipt' | 'payment' | 'expense')}
              options={Object.entries(VOUCHER_TYPES).map(([value, label]) => ({ value, label }))}
            />
          </Field>
          <Field label="التاريخ" required><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
          <Field label="المبلغ (ج.م)" required><Input type="number" min={0} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
          <Field label="حساب الخزينة / البنك" required>
            <Select value={cashAccountId} onChange={(event) => setCashAccountId(event.target.value)} options={accounts.map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))} placeholder="اختر الحساب" />
          </Field>
          <Field label="الحساب المقابل" required hint={type === 'receipt' ? 'حساب الإيراد أو العميل المدين' : 'حساب المصروف أو المورد الدائن'}>
            <Select value={counterAccountId} onChange={(event) => setCounterAccountId(event.target.value)} options={accounts.map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))} placeholder="اختر الحساب" />
          </Field>
          <Field label="الفرع (اختياري)">
            <Select value={branchId} onChange={(event) => setBranchId(event.target.value)} options={branchOptions} placeholder="بدون فرع" />
          </Field>
        </div>
        <Field label="البيان" required><Input value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
        <Field label="المرجع (رقم شيك / إيصال)"><Input value={reference} onChange={(event) => setReference(event.target.value)} dir="ltr" /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// دليل الحسابات
// ---------------------------------------------------------------------------

function AccountsTab() {
  const toast = useToast();
  const invalidate = useInvalidateAccounting();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canManage = hasPermission('accounting.manage');
  const [type, setType] = useState('');
  const [editing, setEditing] = useState<AccountRow | 'new' | null>(null);
  const query = useAccounts();

  const filtered = (query.data ?? []).filter((account) => !type || account.type === type);
  const byType = Object.keys(ACCOUNT_TYPES).filter((key) => filtered.some((account) => account.type === key));

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select
            value={type}
            onChange={(event) => setType(event.target.value)}
            placeholder="كل الأنواع"
            options={Object.entries(ACCOUNT_TYPES).map(([value, label]) => ({ value, label }))}
          />
          <div className="toolbar__spacer" />
          {canManage ? <Button onClick={() => setEditing('new')}>حساب جديد</Button> : null}
        </div>
      </Card>
      <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
        {byType.length === 0 ? (
          <Card><div style={{ padding: 20, textAlign: 'center' }} className="erp-muted">لا توجد حسابات</div></Card>
        ) : (
          byType.map((accountType) => (
            <Card key={accountType} title={ACCOUNT_TYPES[accountType]} padded={false}>
              <DataTable<AccountRow>
                rows={filtered.filter((account) => account.type === accountType)}
                rowKey={(row) => row.id}
                dense
                columns={[
                  { key: 'code', header: 'الرمز', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.code}</span> },
                  { key: 'name', header: 'اسم الحساب', render: (row) => <span>{row.name}{row.isSystem ? <Badge tone="neutral">نظامي</Badge> : null}</span> },
                  { key: 'isPostable', header: 'قابل للترحيل', render: (row) => (row.isPostable ? 'نعم' : 'حساب تجميعي') },
                  { key: 'isActive', header: 'الحالة', render: (row) => <ActiveBadge active={row.isActive} /> },
                  {
                    key: 'actions',
                    header: 'إجراءات',
                    render: (row) => (canManage ? <Button size="sm" variant="secondary" onClick={() => setEditing(row)}>تعديل</Button> : null),
                  },
                ]}
              />
            </Card>
          ))
        )}
      </AsyncBlock>

      {editing ? (
        <AccountModal
          account={editing === 'new' ? null : editing}
          allAccounts={query.data ?? []}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            invalidate();
            toast.success('تم حفظ الحساب');
          }}
        />
      ) : null}
    </div>
  );
}

function AccountModal({
  account,
  allAccounts,
  onClose,
  onDone,
}: {
  account: AccountRow | null;
  allAccounts: AccountRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [code, setCode] = useState(account?.code ?? '');
  const [name, setName] = useState(account?.name ?? '');
  const [type, setType] = useState(account?.type ?? 'asset');
  const [parentId, setParentId] = useState(account?.parentId ?? '');
  const [isPostable, setIsPostable] = useState(account?.isPostable ?? true);
  const [isActive, setIsActive] = useState(account?.isActive ?? true);
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () => {
      if (account) return api.patch(`/accounting/accounts/${account.id}`, { name: name.trim(), isPostable, isActive });
      return api.post('/accounting/accounts', { code: code.trim(), name: name.trim(), type, parentId: parentId || undefined, isPostable, isActive });
    },
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={account ? `تعديل الحساب: ${account.name}` : 'حساب جديد'}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!account && code.trim().length === 0) { setError('رمز الحساب مطلوب'); return; }
              if (name.trim().length < 2) { setError('اسم الحساب مطلوب'); return; }
              mutation.mutate();
            }}
          >
            حفظ
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="رمز الحساب" required hint={account ? 'لا يمكن تغيير الرمز' : 'مثال: 1110'}>
            <Input value={code} onChange={(event) => setCode(event.target.value)} disabled={Boolean(account)} dir="ltr" />
          </Field>
          <Field label="اسم الحساب" required><Input value={name} onChange={(event) => setName(event.target.value)} /></Field>
          <Field label="نوع الحساب" required>
            <Select
              value={type}
              onChange={(event) => setType(event.target.value)}
              disabled={Boolean(account)}
              options={Object.entries(ACCOUNT_TYPES).map(([value, label]) => ({ value, label }))}
            />
          </Field>
          {!account ? (
            <Field label="الحساب الأب (اختياري)">
              <Select
                value={parentId}
                onChange={(event) => setParentId(event.target.value)}
                placeholder="بدون حساب أب"
                options={allAccounts.filter((a) => a.type === type).map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))}
              />
            </Field>
          ) : null}
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={isPostable} disabled={Boolean(account?.isSystem)} onChange={(event) => setIsPostable(event.target.checked)} />
          <span>حساب قابل للترحيل (تُسجَّل عليه القيود مباشرة)</span>
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
          <span>حساب نشط</span>
        </label>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// القوائم المالية
// ---------------------------------------------------------------------------

function ReportsTab() {
  const [report, setReport] = useState('trial');
  const branchId = useUi((state) => state.branchId);
  const [from, setFrom] = useState(monthStartInput());
  const [to, setTo] = useState(todayInput());
  const [asOf, setAsOf] = useState(todayInput());
  const [accountId, setAccountId] = useState('');
  const accountsQuery = useAccounts(report === 'ledger');
  const postableAccounts = (accountsQuery.data ?? []).filter((a) => a.isPostable);

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select
            value={report}
            onChange={(event) => setReport(event.target.value)}
            options={[
              { value: 'trial', label: 'ميزان المراجعة' },
              { value: 'income', label: 'قائمة الدخل' },
              { value: 'balance', label: 'الميزانية العمومية' },
              { value: 'cash', label: 'التدفقات النقدية' },
              { value: 'ledger', label: 'دفتر الأستاذ العام' },
            ]}
          />
          {report === 'balance' ? (
            <Input type="date" value={asOf} onChange={(event) => setAsOf(event.target.value)} aria-label="كما في تاريخ" style={{ width: 160 }} />
          ) : (
            <>
              <Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} aria-label="من تاريخ" style={{ width: 150 }} />
              <Input type="date" value={to} onChange={(event) => setTo(event.target.value)} aria-label="إلى تاريخ" style={{ width: 150 }} />
            </>
          )}
          {report === 'ledger' ? (
            <Select
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
              placeholder="اختر الحساب"
              options={postableAccounts.map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))}
            />
          ) : null}
        </div>
      </Card>
      {report === 'trial' ? <TrialBalanceView from={from} to={to} branchId={branchId} /> : null}
      {report === 'income' ? <IncomeStatementView from={from} to={to} branchId={branchId} /> : null}
      {report === 'balance' ? <BalanceSheetView asOf={asOf} branchId={branchId} /> : null}
      {report === 'cash' ? <CashFlowView from={from} to={to} /> : null}
      {report === 'ledger' ? <LedgerView accountId={accountId} from={from} to={to} /> : null}
    </div>
  );
}

function TrialBalanceView({ from, to, branchId }: { from: string; to: string; branchId: string }) {
  const query = useQuery({
    queryKey: ['trial-balance', from, to, branchId],
    queryFn: () => api.get<TrialBalance>('/accounting/trial-balance', { from, to, branchId: branchId || undefined }),
  });
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-3">
            <StatCard label="إجمالي المدين" value={formatMoney(data.totalDebit)} />
            <StatCard label="إجمالي الدائن" value={formatMoney(data.totalCredit)} />
            <StatCard label="توازن الميزان" value={data.balanced ? 'متوازن' : 'غير متوازن'} tone={data.balanced ? 'success' : 'danger'} />
          </div>
          <Card padded={false}>
            <DataTable<TrialRow>
              rows={data.rows}
              rowKey={(row) => row.accountId}
              dense
              empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد حركات في الفترة</div>}
              columns={[
                { key: 'code', header: 'الرمز', render: (row) => <span className="ltr">{row.code}</span> },
                { key: 'name', header: 'الحساب', render: (row) => row.name },
                { key: 'type', header: 'النوع', render: (row) => ACCOUNT_TYPES[row.type] ?? row.type },
                { key: 'debitMinor', header: 'مدين', align: 'end', render: (row) => <span className="num">{formatMoney(row.debitMinor)}</span> },
                { key: 'creditMinor', header: 'دائن', align: 'end', render: (row) => <span className="num">{formatMoney(row.creditMinor)}</span> },
              ]}
            />
          </Card>
        </div>
      ) : null}
    </AsyncBlock>
  );
}

function IncomeStatementView({ from, to, branchId }: { from: string; to: string; branchId: string }) {
  const query = useQuery({
    queryKey: ['income-statement', from, to, branchId],
    queryFn: () => api.get<IncomeStatement>('/accounting/income-statement', { from, to, branchId: branchId || undefined }),
  });
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-3">
            <StatCard label="إجمالي الإيرادات" value={formatMoney(data.totalRevenue)} tone="success" />
            <StatCard label="إجمالي المصروفات" value={formatMoney(data.totalExpenses)} tone="warning" />
            <StatCard label={`صافي الربح / الخسارة`} value={formatMoney(data.netIncome)} tone={data.netIncome >= 0 ? 'success' : 'danger'} hint={`تكلفة المبيعات ومجمل الربح: ${formatMoney(data.grossProfit)}`} />
          </div>
          <div className="erp-grid-2">
            <Card title="الإيرادات" padded={false}>
              <DataTable<StatementLine>
                rows={data.revenue}
                rowKey={(row) => row.accountId}
                dense
                empty={<div style={{ padding: 16, textAlign: 'center' }}>لا توجد إيرادات</div>}
                columns={[
                  { key: 'code', header: 'الرمز', render: (row) => <span className="ltr">{row.code}</span> },
                  { key: 'name', header: 'الحساب', render: (row) => row.name },
                  { key: 'amountMinor', header: 'المبلغ', align: 'end', render: (row) => <span className="num">{formatMoney(row.amountMinor)}</span> },
                ]}
              />
            </Card>
            <Card title="المصروفات" padded={false}>
              <DataTable<StatementLine>
                rows={data.expenses}
                rowKey={(row) => row.accountId}
                dense
                empty={<div style={{ padding: 16, textAlign: 'center' }}>لا توجد مصروفات</div>}
                columns={[
                  { key: 'code', header: 'الرمز', render: (row) => <span className="ltr">{row.code}</span> },
                  { key: 'name', header: 'الحساب', render: (row) => row.name },
                  { key: 'amountMinor', header: 'المبلغ', align: 'end', render: (row) => <span className="num">{formatMoney(row.amountMinor)}</span> },
                ]}
              />
            </Card>
          </div>
        </div>
      ) : null}
    </AsyncBlock>
  );
}

function BalanceSheetView({ asOf, branchId }: { asOf: string; branchId: string }) {
  const query = useQuery({
    queryKey: ['balance-sheet', asOf, branchId],
    queryFn: () => api.get<BalanceSheet>('/accounting/balance-sheet', { asOf, branchId: branchId || undefined }),
  });
  const data = query.data;
  const renderSection = (title: string, rows: BalanceSheetLine[], total: number) => (
    <Card title={title} padded={false}>
      <DataTable<BalanceSheetLine>
        rows={rows}
        rowKey={(row) => row.accountId}
        dense
        empty={<div style={{ padding: 16, textAlign: 'center' }}>لا توجد أرصدة</div>}
        columns={[
          { key: 'code', header: 'الرمز', render: (row) => <span className="ltr">{row.code}</span> },
          { key: 'name', header: 'الحساب', render: (row) => row.name },
          { key: 'balance', header: 'الرصيد', align: 'end', render: (row) => <span className="num">{formatMoney(row.debit - row.credit)}</span> },
        ]}
        footer={
          <tr>
            <td colSpan={2} style={{ fontWeight: 800 }}>الإجمالي</td>
            <td className="num" style={{ textAlign: 'end', fontWeight: 800 }}>{formatMoney(total)}</td>
          </tr>
        }
      />
    </Card>
  );
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-3">
            <StatCard label="إجمالي الأصول" value={formatMoney(data.totalAssets)} />
            <StatCard label="إجمالي الالتزامات + حقوق الملكية" value={formatMoney(data.totalLiabilitiesAndEquity)} tone={data.balanced ? 'success' : 'danger'} hint={`التزامات: ${formatMoney(data.totalLiabilities)} · حقوق ملكية: ${formatMoney(data.totalEquity)}`} />
            <StatCard label="أرباح محتجزة (الفترة الجارية)" value={formatMoney(data.retainedEarningsCurrent)} />
          </div>
          <div className="erp-grid-2">
            <div className="page-stack">
              {renderSection('الأصول', data.assets, data.totalAssets)}
            </div>
            <div className="page-stack">
              {renderSection('الالتزامات', data.liabilities, data.totalLiabilities)}
              {renderSection('حقوق الملكية', data.equity, data.totalEquity)}
            </div>
          </div>
        </div>
      ) : null}
    </AsyncBlock>
  );
}

function CashFlowView({ from, to }: { from: string; to: string }) {
  const query = useQuery({
    queryKey: ['cash-flow', from, to],
    queryFn: () => api.get<CashFlow>('/accounting/cash-flow', { from, to }),
  });
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-4">
            <StatCard label="رصيد النقدية أول الفترة" value={formatMoney(data.openingCashMinor)} />
            <StatCard label="رصيد النقدية آخر الفترة" value={formatMoney(data.closingCashMinor)} />
            <StatCard label="صافي التغير" value={formatMoney(data.netChangeMinor)} tone={data.netChangeMinor >= 0 ? 'success' : 'danger'} />
            <StatCard label="عدد مصادر الحركة" value={formatNumber(data.bySource.length)} />
          </div>
          <Card title="التدفقات النقدية حسب المصدر" padded={false}>
            <DataTable<CashFlow['bySource'][number]>
              rows={data.bySource}
              rowKey={(row) => row.sourceType}
              dense
              empty={<div style={{ padding: 16, textAlign: 'center' }}>لا توجد حركات نقدية</div>}
              columns={[
                { key: 'sourceType', header: 'المصدر', render: (row) => <span className="ltr">{row.sourceType || '—'}</span> },
                { key: 'inflow', header: 'التدفق الداخل', align: 'end', render: (row) => <span className="num" style={{ color: 'var(--erp-success)' }}>{formatMoney(row.inflow)}</span> },
                { key: 'outflow', header: 'التدفق الخارج', align: 'end', render: (row) => <span className="num" style={{ color: 'var(--erp-danger)' }}>{formatMoney(row.outflow)}</span> },
                { key: 'net', header: 'الصافي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.net)}</span> },
              ]}
            />
          </Card>
        </div>
      ) : null}
    </AsyncBlock>
  );
}

function LedgerView({ accountId, from, to }: { accountId: string; from: string; to: string }) {
  const query = useQuery({
    queryKey: ['general-ledger', accountId, from, to],
    queryFn: () => api.get<GeneralLedger>('/accounting/general-ledger', { accountId, from: from || undefined, to: to || undefined }),
    enabled: Boolean(accountId),
  });
  if (!accountId) {
    return <Card><div className="erp-muted" style={{ padding: 20, textAlign: 'center' }}>اختر حساباً من القائمة لعرض دفتر الأستاذ الخاص به.</div></Card>;
  }
  const data = query.data;
  return (
    <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
      {data ? (
        <div className="page-stack">
          <div className="erp-grid-3">
            <StatCard label={`الحساب: ${data.account.name}`} value={<span className="ltr">{data.account.code}</span>} />
            <StatCard label="الرصيد الافتتاحي" value={formatMoney(data.openingBalanceMinor)} />
            <StatCard label="الرصيد الختامي" value={formatMoney(data.closingBalanceMinor)} tone="success" />
          </div>
          <Card padded={false}>
            <DataTable<LedgerRow>
              rows={data.rows}
              rowKey={(row) => `${row.entryId}-${row.debitMinor}-${row.creditMinor}`}
              dense
              empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد حركات على هذا الحساب</div>}
              columns={[
                { key: 'date', header: 'التاريخ', render: (row) => formatDate(row.date) },
                { key: 'entryNo', header: 'رقم القيد', render: (row) => <span className="ltr">{row.entryNo}</span> },
                { key: 'description', header: 'البيان', render: (row) => row.description },
                { key: 'sourceType', header: 'المصدر', render: (row) => <Badge tone="neutral">{row.sourceType || 'manual'}</Badge> },
                { key: 'debitMinor', header: 'مدين', align: 'end', render: (row) => <span className="num">{row.debitMinor ? formatMoney(row.debitMinor) : '—'}</span> },
                { key: 'creditMinor', header: 'دائن', align: 'end', render: (row) => <span className="num">{row.creditMinor ? formatMoney(row.creditMinor) : '—'}</span> },
                { key: 'balanceMinor', header: 'الرصيد', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.balanceMinor)}</span> },
              ]}
            />
          </Card>
        </div>
      ) : null}
    </AsyncBlock>
  );
}

// ---------------------------------------------------------------------------
// الفترات المالية
// ---------------------------------------------------------------------------

function PeriodsTab() {
  const toast = useToast();
  const invalidate = useInvalidateAccounting();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canClose = hasPermission('accounting.close');
  const [confirmClose, setConfirmClose] = useState<PeriodRow | null>(null);
  const [note, setNote] = useState('');

  const query = useQuery({
    queryKey: ['periods'],
    queryFn: () => api.get<PeriodRow[]>('/accounting/periods'),
  });

  const closeMutation = useMutation({
    mutationFn: (period: PeriodRow) => api.post(`/accounting/periods/${period._id}/close`, { note: note.trim() || undefined }),
    onSuccess: () => {
      toast.success('تم إقفال الفترة المحاسبية');
      setConfirmClose(null);
      setNote('');
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const reopenMutation = useMutation({
    mutationFn: (period: PeriodRow) => api.post(`/accounting/periods/${period._id}/reopen`),
    onSuccess: () => {
      toast.success('تمت إعادة فتح الفترة');
      invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="page-stack">
      <Card>
        <span className="erp-muted" style={{ fontSize: 13 }}>
          لا يمكن ترحيل قيود جديدة داخل فترة مقفلة. إعادة فتح الفترات متاحة لمسؤولي المحاسبة وتُسجَّل في سجل التدقيق.
        </span>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<PeriodRow>
            rows={query.data ?? []}
            rowKey={(row) => String(row._id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد فترات مالية</div>}
            columns={[
              { key: 'period', header: 'الفترة', render: (row) => <span style={{ fontWeight: 700 }}>{row.year} / {String(row.month).padStart(2, '0')}</span> },
              { key: 'startDate', header: 'من', render: (row) => formatDate(row.startDate) },
              { key: 'endDate', header: 'إلى', render: (row) => formatDate(row.endDate) },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status === 'open' ? 'open_period' : row.status} /> },
              { key: 'closedAt', header: 'تاريخ الإقفال', render: (row) => (row.closedAt ? formatDateTime(row.closedAt) : '—') },
              {
                key: 'actions',
                header: 'إجراء',
                render: (row) =>
                  canClose ? (
                    row.status === 'open' ? (
                      <Button size="sm" variant="secondary" onClick={() => { setNote(''); setConfirmClose(row); }}>إقفال الفترة</Button>
                    ) : row.status === 'closed' ? (
                      <Button size="sm" variant="ghost" loading={reopenMutation.isPending} onClick={() => reopenMutation.mutate(row)}>إعادة فتح</Button>
                    ) : null
                  ) : null,
              },
            ]}
          />
        </AsyncBlock>
      </Card>

      {confirmClose ? (
        <Modal
          open
          onClose={() => setConfirmClose(null)}
          title={`إقفال فترة ${confirmClose.year} / ${String(confirmClose.month).padStart(2, '0')}`}
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmClose(null)}>تراجع</Button>
              <Button loading={closeMutation.isPending} onClick={() => closeMutation.mutate(confirmClose)}>تأكيد الإقفال</Button>
            </>
          }
        >
          <div className="page-stack">
            <p style={{ margin: 0 }}>بعد الإقفال لن يُسمح بترحيل أي قيد بتاريخ يقع داخل هذه الفترة حتى تُعاد فتحها.</p>
            <Field label="ملاحظة الإقفال (اختيارية)"><Textarea value={note} onChange={(event) => setNote(event.target.value)} /></Field>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

void fromMinor; void useEffect;
