import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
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
  Textarea,
  useToast,
} from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { AsyncBlock, StatusBadge } from '../components/common';
import { formatDateTime, formatMoney, formatNumber, formatQty, fromMinor, toMinor } from '../lib/format';
import { useBranchOptions } from '../lib/branches';
import { branchQuery, useUi } from '../store/ui';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface ShiftRow {
  id: string;
  shiftNo: string;
  branchId: string;
  deviceId: string | null;
  cashierId: string;
  cashierName: string;
  registerName: string;
  status: string;
  openedAt: string;
  closedAt: string | null;
  openingFloatMinor: number;
  cashSalesMinor: number;
  cardSalesMinor: number;
  otherSalesMinor: number;
  totalSalesMinor: number;
  totalReturnsMinor: number;
  cashRefundsMinor: number;
  cashInMinor: number;
  cashOutMinor: number;
  invoiceCount: number;
  returnCount: number;
  expectedCashMinor: number;
  countedCashMinor: number | null;
  differenceMinor: number | null;
  closingNote: string;
  notes: string;
  approvedAt: string | null;
  approvedByName: string;
  journalEntryId: string | null;
}

interface ShiftMovement {
  id: string;
  movementNo: string;
  direction: 'in' | 'out';
  amountMinor: number;
  reason: string;
  occurredAt: string;
  createdByName: string;
}

interface ShiftDetail extends ShiftRow {
  movements: ShiftMovement[];
}

interface DeviceLite {
  id: string;
  code: string;
  name: string;
  branchId: string;
}

export function ShiftsPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canManage = hasPermission('cash.manage');
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [openModal, setOpenModal] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['shifts', page, status, from, to, branchId],
    queryFn: () =>
      api.get<Paginated<ShiftRow>>('/shifts', {
        ...branchQuery({
          page,
          pageSize: 15,
          status: status || undefined,
          from: from ? `${from}T00:00:00.000Z` : undefined,
          to: to ? `${to}T23:59:59.999Z` : undefined,
        }),
      }),
  });
  const rows = query.data?.items ?? [];
  const openCount = rows.filter((row) => row.status === 'open').length;
  const totalDiff = rows.reduce((sum, row) => sum + (row.differenceMinor ?? 0), 0);

  return (
    <div className="page-stack">
      <PageHeader
        title="النقدية والورديات"
        subtitle="متابعة ورديات الصندوق وإيراداته ومصروفاته وتسوية الفروقات"
        actions={canManage ? <Button onClick={() => setOpenModal(true)}>فتح وردية جديدة</Button> : null}
      />
      <div className="erp-grid-3">
        <StatCard label="ورديات مفتوحة (في الصفحة الحالية)" value={formatQty(openCount)} tone={openCount > 0 ? 'success' : 'default'} />
        <StatCard label="إجمالي المبيعات بالصفحة" value={formatMoney(rows.reduce((sum, row) => sum + row.totalSalesMinor, 0))} />
        <StatCard label="صافي فروقات الصندوق بالصفحة" value={formatMoney(totalDiff)} tone={totalDiff < 0 ? 'danger' : totalDiff > 0 ? 'warning' : 'default'} />
      </div>
      <Card>
        <div className="toolbar">
          <Select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            placeholder="كل الحالات"
            options={[
              { value: 'open', label: 'مفتوحة' },
              { value: 'closed', label: 'مغلقة' },
            ]}
          />
          <Input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} aria-label="من تاريخ" style={{ width: 150 }} />
          <Input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} aria-label="إلى تاريخ" style={{ width: 150 }} />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<ShiftRow>
            rows={rows}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetailId(row.id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد ورديات مطابقة</div>}
            columns={[
              { key: 'shiftNo', header: 'رقم الوردية', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.shiftNo}</span> },
              { key: 'openedAt', header: 'الفتح', render: (row) => formatDateTime(row.openedAt) },
              { key: 'cashierName', header: 'أمين الصندوق', render: (row) => row.cashierName || '—' },
              { key: 'registerName', header: 'الماكينة', render: (row) => row.registerName || '—' },
              { key: 'invoiceCount', header: 'الفواتير', align: 'center', render: (row) => formatQty(row.invoiceCount) },
              { key: 'totalSalesMinor', header: 'المبيعات', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalSalesMinor)}</span> },
              { key: 'expectedCashMinor', header: 'النقدي المتوقع', align: 'end', render: (row) => <span className="num">{formatMoney(row.expectedCashMinor)}</span> },
              { key: 'countedCashMinor', header: 'النقدي المعدود', align: 'end', render: (row) => <span className="num">{row.countedCashMinor === null ? '—' : formatMoney(row.countedCashMinor)}</span> },
              {
                key: 'differenceMinor',
                header: 'الفرق',
                align: 'end',
                render: (row) =>
                  row.differenceMinor === null || row.differenceMinor === undefined ? (
                    <span>—</span>
                  ) : (
                    <span className="num" style={{ fontWeight: 700, color: row.differenceMinor < 0 ? 'var(--erp-danger)' : row.differenceMinor > 0 ? 'var(--erp-warning)' : 'var(--erp-success)' }}>
                      {formatMoney(row.differenceMinor)}
                    </span>
                  ),
              },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {openModal ? (
        <OpenShiftModal
          onClose={() => setOpenModal(false)}
          onDone={() => {
            setOpenModal(false);
            void queryClient.invalidateQueries({ queryKey: ['shifts'] });
            toast.success('تم فتح الوردية');
          }}
        />
      ) : null}

      {detailId ? (
        <ShiftDetailModal
          shiftId={detailId}
          canManage={canManage}
          onClose={() => setDetailId(null)}
          onChanged={() => void queryClient.invalidateQueries({ queryKey: ['shifts'] })}
        />
      ) : null}
    </div>
  );
}

function OpenShiftModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const hasPermission = useAuth((state) => state.hasPermission);
  const defaultBranch = useUi((state) => state.branchId);
  const branchOptions = useBranchOptions();
  const [branch, setBranch] = useState(defaultBranch || '');
  const [deviceId, setDeviceId] = useState('');
  const [registerName, setRegisterName] = useState('');
  const [float, setFloat] = useState('0');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  const devicesQuery = useQuery({
    queryKey: ['devices'],
    queryFn: () => api.get<DeviceLite[]>('/devices'),
    enabled: hasPermission('devices.read'),
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!branch && branchOptions.length === 1) setBranch(branchOptions[0].value);
  }, [branch, branchOptions]);

  const branchDevices = (devicesQuery.data ?? []).filter((device) => !branch || device.branchId === branch);

  const mutation = useMutation({
    mutationFn: () =>
      api.post<ShiftRow>('/shifts', {
        branchId: branch,
        deviceId: deviceId || undefined,
        registerName: registerName.trim() || undefined,
        openingFloatMinor: toMinor(float),
        notes: notes.trim() || undefined,
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="فتح وردية صندوق جديدة"
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!branch) { setError('اختر الفرع'); return; }
              if (toMinor(float) < 0) { setError('الرصيد الافتتاحي غير صالح'); return; }
              mutation.mutate();
            }}
          >
            فتح الوردية
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="الفرع" required>
            <Select value={branch} onChange={(event) => { setBranch(event.target.value); setDeviceId(''); }} options={branchOptions} placeholder="اختر الفرع" />
          </Field>
          <Field label="الجهاز (اختياري لوردية إدارية)">
            <Select
              value={deviceId}
              onChange={(event) => setDeviceId(event.target.value)}
              placeholder="بدون جهاز"
              options={branchDevices.map((device) => ({ value: device.id, label: `${device.name} (${device.code})` }))}
            />
          </Field>
          <Field label="اسم الماكينة / الكاونتر">
            <Input value={registerName} onChange={(event) => setRegisterName(event.target.value)} placeholder="مثال: كاونتر 1" />
          </Field>
          <Field label="الرصيد الافتتاحي في الدرج (ج.م)" required>
            <Input type="number" min={0} step="0.01" value={float} onChange={(event) => setFloat(event.target.value)} />
          </Field>
        </div>
        <Field label="ملاحظات"><Textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function ShiftDetailModal({
  shiftId,
  canManage,
  onClose,
  onChanged,
}: {
  shiftId: string;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [dir, setDir] = useState<'in' | 'out'>('out');
  const [moveAmount, setMoveAmount] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [moveError, setMoveError] = useState('');
  const [counted, setCounted] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [closeError, setCloseError] = useState('');
  const [prefilled, setPrefilled] = useState(false);

  const query = useQuery({
    queryKey: ['shift-detail', shiftId],
    queryFn: () => api.get<ShiftDetail>(`/shifts/${shiftId}`),
  });
  const shift = query.data;

  useEffect(() => {
    if (shift && !prefilled) {
      setCounted(fromMinor(shift.expectedCashMinor));
      setPrefilled(true);
    }
  }, [shift, prefilled]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['shift-detail', shiftId] });
    onChanged();
  };

  const movement = useMutation({
    mutationFn: () =>
      api.post(`/shifts/${shiftId}/movements`, { direction: dir, amountMinor: toMinor(moveAmount), reason: moveReason.trim() }),
    onSuccess: () => {
      toast.success('تم تسجيل حركة النقدية');
      setMoveAmount('');
      setMoveReason('');
      refresh();
    },
    onError: (err) => setMoveError(errorMessage(err)),
  });

  const closeShift = useMutation({
    mutationFn: () => api.post(`/shifts/${shiftId}/close`, { countedCashMinor: toMinor(counted), note: closeNote.trim() || undefined }),
    onSuccess: () => {
      toast.success('تم إغلاق الوردية وترحيل قيد الفرق إن وُجد');
      setCloseNote('');
      refresh();
    },
    onError: (err) => setCloseError(errorMessage(err)),
  });

  const approve = useMutation({
    mutationFn: () => api.post(`/shifts/${shiftId}/approve`),
    onSuccess: () => {
      toast.success('تم اعتماد الوردية');
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const open = shift?.status === 'open';

  return (
    <Modal
      open
      onClose={onClose}
      title={shift ? `وردية ${shift.shiftNo}` : 'تفاصيل الوردية'}
      size="xl"
      footer={<Button variant="secondary" onClick={onClose}>إغلاق</Button>}
    >
      <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} compact>
        {shift ? (
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="الحالة"><StatusBadge status={shift.status} /></KeyValue>
              <KeyValue label="أمين الصندوق">{shift.cashierName || '—'}</KeyValue>
              <KeyValue label="الماكينة">{shift.registerName || '—'}</KeyValue>
              <KeyValue label="الفتح">{formatDateTime(shift.openedAt)}</KeyValue>
              <KeyValue label="الإغلاق">{shift.closedAt ? formatDateTime(shift.closedAt) : '—'}</KeyValue>
              <KeyValue label="عدد الفواتير / المرتجعات">{formatNumber(shift.invoiceCount)} / {formatNumber(shift.returnCount)}</KeyValue>
              {shift.notes ? <KeyValue label="ملاحظات الفتح">{shift.notes}</KeyValue> : null}
              {shift.approvedByName ? <KeyValue label="اعتمدها">{shift.approvedByName} — {shift.approvedAt ? formatDateTime(shift.approvedAt) : ''}</KeyValue> : null}
              {shift.closingNote ? <KeyValue label="ملاحظة الإغلاق">{shift.closingNote}</KeyValue> : null}
            </div>

            <div className="erp-grid-2">
              <div className="totals-panel" style={{ marginInlineStart: 0, width: '100%' }}>
                <div className="totals-panel__row"><span>الرصيد الافتتاحي</span><span className="num">{formatMoney(shift.openingFloatMinor)}</span></div>
                <div className="totals-panel__row"><span>مبيعات نقدية</span><span className="num">{formatMoney(shift.cashSalesMinor)}</span></div>
                <div className="totals-panel__row"><span>مبيعات بطاقة</span><span className="num">{formatMoney(shift.cardSalesMinor)}</span></div>
                <div className="totals-panel__row"><span>مبيعات أخرى</span><span className="num">{formatMoney(shift.otherSalesMinor)}</span></div>
                <div className="totals-panel__row"><span>إجمالي المبيعات</span><span className="num">{formatMoney(shift.totalSalesMinor)}</span></div>
                <div className="totals-panel__row"><span>مرتجعات نقدية</span><span className="num">− {formatMoney(shift.cashRefundsMinor)}</span></div>
                <div className="totals-panel__row"><span>إيداعات نقدية</span><span className="num">+ {formatMoney(shift.cashInMinor)}</span></div>
                <div className="totals-panel__row"><span>مسحوبات نقدية</span><span className="num">− {formatMoney(shift.cashOutMinor)}</span></div>
                <div className="totals-panel__row totals-panel__row--grand"><span>النقدي المتوقع بالدرج</span><span className="num">{formatMoney(shift.expectedCashMinor)}</span></div>
              </div>
              <div className="totals-panel" style={{ marginInlineStart: 0, width: '100%' }}>
                <div className="totals-panel__row"><span>إجمالي المرتجعات</span><span className="num">{formatMoney(shift.totalReturnsMinor)}</span></div>
                <div className="totals-panel__row"><span>النقدي المعدود</span><span className="num">{shift.countedCashMinor === null ? '—' : formatMoney(shift.countedCashMinor)}</span></div>
                <div className="totals-panel__row totals-panel__row--grand">
                  <span>الفرق</span>
                  <span className="num" style={{ color: (shift.differenceMinor ?? 0) < 0 ? 'var(--erp-danger)' : (shift.differenceMinor ?? 0) > 0 ? 'var(--erp-warning)' : undefined }}>
                    {shift.differenceMinor === null ? '—' : formatMoney(shift.differenceMinor)}
                  </span>
                </div>
                {shift.journalEntryId ? <div className="erp-muted" style={{ fontSize: 12 }}>تم ترحيل قيد الفرق المحاسبي تلقائياً.</div> : null}
              </div>
            </div>

            <div>
              <h4 style={{ margin: '0 0 8px' }}>حركات النقدية</h4>
              <DataTable<ShiftMovement>
                rows={shift.movements}
                rowKey={(row) => row.id}
                dense
                empty={<div style={{ padding: 14, textAlign: 'center' }}>لا توجد حركات نقدية مسجلة</div>}
                columns={[
                  { key: 'occurredAt', header: 'الوقت', render: (row) => formatDateTime(row.occurredAt) },
                  { key: 'direction', header: 'النوع', render: (row) => <StatusBadge status={row.direction === 'in' ? 'active' : 'closed'} label={row.direction === 'in' ? 'إيداع' : 'سحب'} /> },
                  { key: 'amountMinor', header: 'المبلغ', align: 'end', render: (row) => <span className="num">{formatMoney(row.amountMinor)}</span> },
                  { key: 'reason', header: 'السبب' },
                  { key: 'createdByName', header: 'بواسطة' },
                ]}
              />
            </div>

            {open && canManage ? (
              <div className="erp-grid-2">
                <Card title="تسجيل حركة نقدية">
                  <div className="page-stack" style={{ gap: 10 }}>
                    <div className="erp-grid-2">
                      <Field label="النوع">
                        <Select
                          value={dir}
                          onChange={(event) => setDir(event.target.value as 'in' | 'out')}
                          options={[
                            { value: 'in', label: 'إيداع نقدي في الدرج' },
                            { value: 'out', label: 'سحب / مصروف نقدي' },
                          ]}
                        />
                      </Field>
                      <Field label="المبلغ (ج.م)">
                        <Input type="number" min={0} step="0.01" value={moveAmount} onChange={(event) => setMoveAmount(event.target.value)} />
                      </Field>
                    </div>
                    <Field label="السبب">
                      <Input value={moveReason} onChange={(event) => setMoveReason(event.target.value)} placeholder="مثال: مصروف نظافة / إيداع من الخزنة" />
                    </Field>
                    {moveError ? <div className="form-error">{moveError}</div> : null}
                    <div>
                      <Button
                        variant="secondary"
                        loading={movement.isPending}
                        onClick={() => {
                          setMoveError('');
                          if (toMinor(moveAmount) <= 0) { setMoveError('المبلغ يجب أن يكون أكبر من صفر'); return; }
                          if (moveReason.trim().length < 3) { setMoveError('سبب الحركة مطلوب'); return; }
                          movement.mutate();
                        }}
                      >
                        حفظ الحركة
                      </Button>
                    </div>
                  </div>
                </Card>

                <Card title="إغلاق الوردية">
                  <div className="page-stack" style={{ gap: 10 }}>
                    <Field label="النقدية الفعلية المعدودة (ج.م)" required hint={`المتوقع: ${formatMoney(shift.expectedCashMinor)}`}>
                      <Input type="number" min={0} step="0.01" value={counted} onChange={(event) => setCounted(event.target.value)} />
                    </Field>
                    <Field label="ملاحظة الإغلاق">
                      <Textarea value={closeNote} onChange={(event) => setCloseNote(event.target.value)} />
                    </Field>
                    <div className="erp-muted" style={{ fontSize: 12.5 }}>
                      الفرق = المعدود − المتوقع: {formatMoney(toMinor(counted) - shift.expectedCashMinor)}
                    </div>
                    {closeError ? <div className="form-error">{closeError}</div> : null}
                    <div>
                      <Button
                        variant="danger"
                        loading={closeShift.isPending}
                        onClick={() => {
                          setCloseError('');
                          if (counted.trim() === '' || toMinor(counted) < 0) { setCloseError('أدخل المبلغ المعدود'); return; }
                          closeShift.mutate();
                        }}
                      >
                        إغلاق الوردية
                      </Button>
                    </div>
                  </div>
                </Card>
              </div>
            ) : null}

            {shift.status === 'closed' && !shift.approvedAt && canManage ? (
              <div className="inline-actions">
                <Button loading={approve.isPending} onClick={() => approve.mutate()}>اعتماد الوردية</Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </AsyncBlock>
    </Modal>
  );
}

void SearchField;
