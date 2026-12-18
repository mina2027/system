import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Card,
  Checkbox,
  DataTable,
  Field,
  Input,
  KeyValue,
  Modal,
  PageHeader,
  Pagination,
  SearchField,
  Select,
  Textarea,
  useToast,
} from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { ActiveBadge, AsyncBlock, StatusBadge } from '../components/common';
import { useDebounced } from '../lib/hooks';
import { formatDate, formatMoney, toMinor, fromMinor } from '../lib/format';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SupplierRow {
  id: string;
  code: string;
  name: string;
  phone: string;
  email: string;
  taxNumber: string;
  address: string;
  paymentTermsDays: number;
  balanceMinor: number;
  notes: string;
  isActive: boolean;
  createdAt: string;
}

interface SupplierInvoiceRow {
  id: string;
  invoiceNo: string;
  invoiceDate: string;
  amountMinor: number;
  taxMinor: number;
  totalMinor: number;
  paidMinor: number;
  status: string;
  dueDate: string | null;
}

interface SupplierDetail extends SupplierRow {
  invoices: SupplierInvoiceRow[];
}

export function SuppliersPage() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('suppliers.write');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [active, setActive] = useState('');
  const [editing, setEditing] = useState<SupplierRow | 'new' | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['suppliers', page, debouncedSearch, active],
    queryFn: () =>
      api.get<Paginated<SupplierRow>>('/suppliers', {
        page,
        pageSize: 15,
        search: debouncedSearch || undefined,
        active: active || undefined,
      }),
  });

  return (
    <div className="page-stack">
      <PageHeader
        title="الموردون"
        subtitle="إدارة بيانات الموردين وأرصدتهم وفواتيرهم"
        actions={canWrite ? <Button onClick={() => setEditing('new')}>مورد جديد</Button> : null}
      />
      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث بالاسم أو الكود أو الهاتف…" />
          <Select
            value={active}
            onChange={(event) => { setActive(event.target.value); setPage(1); }}
            placeholder="كل الموردين"
            options={[
              { value: 'true', label: 'النشطون فقط' },
              { value: 'false', label: 'غير النشطين' },
            ]}
          />
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<SupplierRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetailId(row.id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا يوجد موردون مطابقون</div>}
            columns={[
              { key: 'code', header: 'الكود', render: (row) => <span className="ltr">{row.code}</span>, width: '110px' },
              { key: 'name', header: 'الاسم', render: (row) => <span style={{ fontWeight: 700 }}>{row.name}</span> },
              { key: 'phone', header: 'الهاتف', render: (row) => <span className="ltr">{row.phone || '—'}</span> },
              { key: 'taxNumber', header: 'الرقم الضريبي', render: (row) => <span className="ltr">{row.taxNumber || '—'}</span> },
              { key: 'paymentTermsDays', header: 'مهلة السداد', align: 'center', render: (row) => `${row.paymentTermsDays} يوم` },
              { key: 'balanceMinor', header: 'الرصيد المستحق', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700, color: row.balanceMinor > 0 ? 'var(--erp-danger)' : undefined }}>{formatMoney(row.balanceMinor)}</span> },
              { key: 'isActive', header: 'الحالة', render: (row) => <ActiveBadge active={row.isActive} /> },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {editing ? (
        <SupplierFormModal
          supplier={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
            toast.success('تم حفظ بيانات المورد');
          }}
        />
      ) : null}

      {detailId ? (
        <SupplierDetailModal
          supplierId={detailId}
          canWrite={canWrite}
          onClose={() => setDetailId(null)}
          onEdit={(supplier) => { setDetailId(null); setEditing(supplier); }}
        />
      ) : null}
    </div>
  );
}

function SupplierFormModal({
  supplier,
  onClose,
  onSaved,
}: {
  supplier: SupplierRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(supplier?.name ?? '');
  const [code, setCode] = useState(supplier?.code ?? '');
  const [phone, setPhone] = useState(supplier?.phone ?? '');
  const [email, setEmail] = useState(supplier?.email ?? '');
  const [taxNumber, setTaxNumber] = useState(supplier?.taxNumber ?? '');
  const [address, setAddress] = useState(supplier?.address ?? '');
  const [paymentTermsDays, setPaymentTermsDays] = useState(String(supplier?.paymentTermsDays ?? 30));
  const [notes, setNotes] = useState(supplier?.notes ?? '');
  const [isActive, setIsActive] = useState(supplier?.isActive ?? true);
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        code: code.trim() || undefined,
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
        taxNumber: taxNumber.trim() || undefined,
        address: address.trim() || undefined,
        paymentTermsDays: Number(paymentTermsDays) || 0,
        notes: notes.trim() || undefined,
        isActive,
      };
      return supplier ? api.patch(`/suppliers/${supplier.id}`, payload) : api.post('/suppliers', payload);
    },
    onSuccess: onSaved,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={supplier ? `تعديل المورد: ${supplier.name}` : 'مورد جديد'}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} onClick={() => { setError(''); if (name.trim().length < 2) { setError('اسم المورد مطلوب'); return; } mutation.mutate(); }}>حفظ</Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="اسم المورد" required><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="الكود (تلقائي إن تُرك فارغاً)"><Input value={code} onChange={(e) => setCode(e.target.value)} dir="ltr" /></Field>
          <Field label="الهاتف"><Input value={phone} onChange={(e) => setPhone(e.target.value)} dir="ltr" /></Field>
          <Field label="البريد الإلكتروني"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" /></Field>
          <Field label="الرقم الضريبي"><Input value={taxNumber} onChange={(e) => setTaxNumber(e.target.value)} dir="ltr" /></Field>
          <Field label="مهلة السداد (أيام)"><Input type="number" min={0} max={365} value={paymentTermsDays} onChange={(e) => setPaymentTermsDays(e.target.value)} /></Field>
        </div>
        <Field label="العنوان"><Input value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
        <Field label="ملاحظات"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <Checkbox label="مورد نشط" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function SupplierDetailModal({
  supplierId,
  canWrite,
  onClose,
  onEdit,
}: {
  supplierId: string;
  canWrite: boolean;
  onClose: () => void;
  onEdit: (supplier: SupplierRow) => void;
}) {
  const query = useQuery({
    queryKey: ['supplier-detail', supplierId],
    queryFn: () => api.get<SupplierDetail>(`/suppliers/${supplierId}`),
  });
  const data = query.data;

  return (
    <Modal
      open
      onClose={onClose}
      title={data ? `المورد: ${data.name}` : 'تفاصيل المورد'}
      size="xl"
      footer={
        <>
          {canWrite && data ? <Button variant="secondary" onClick={() => onEdit(data)}>تعديل البيانات</Button> : null}
          <Button onClick={onClose}>إغلاق</Button>
        </>
      }
    >
      <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} compact>
        {data ? (
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="الكود"><span className="ltr">{data.code}</span></KeyValue>
              <KeyValue label="الحالة"><ActiveBadge active={data.isActive} /></KeyValue>
              <KeyValue label="الهاتف"><span className="ltr">{data.phone || '—'}</span></KeyValue>
              <KeyValue label="البريد الإلكتروني"><span className="ltr">{data.email || '—'}</span></KeyValue>
              <KeyValue label="الرقم الضريبي"><span className="ltr">{data.taxNumber || '—'}</span></KeyValue>
              <KeyValue label="مهلة السداد">{data.paymentTermsDays} يوم</KeyValue>
              <KeyValue label="العنوان">{data.address || '—'}</KeyValue>
              <KeyValue label="الرصيد المستحق"><span className="num" style={{ fontWeight: 800 }}>{formatMoney(data.balanceMinor)}</span></KeyValue>
              {data.notes ? <KeyValue label="ملاحظات">{data.notes}</KeyValue> : null}
            </div>
            <div>
              <h4 style={{ margin: '0 0 8px' }}>فواتير المورد</h4>
              <DataTable<SupplierInvoiceRow>
                rows={data.invoices ?? []}
                rowKey={(row) => row.id}
                dense
                empty={<div style={{ padding: 14, textAlign: 'center' }}>لا توجد فواتير مسجلة لهذا المورد</div>}
                columns={[
                  { key: 'invoiceNo', header: 'رقم الفاتورة', render: (row) => <span className="ltr">{row.invoiceNo}</span> },
                  { key: 'invoiceDate', header: 'تاريخ الفاتورة', render: (row) => formatDate(row.invoiceDate) },
                  { key: 'totalMinor', header: 'الإجمالي', align: 'end', render: (row) => <span className="num">{formatMoney(row.totalMinor)}</span> },
                  { key: 'paidMinor', header: 'المدفوع', align: 'end', render: (row) => <span className="num">{formatMoney(row.paidMinor)}</span> },
                  { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
                  { key: 'dueDate', header: 'تاريخ الاستحقاق', render: (row) => (row.dueDate ? formatDate(row.dueDate) : '—') },
                ]}
              />
            </div>
          </div>
        ) : null}
      </AsyncBlock>
    </Modal>
  );
}

// يُستخدم في صفحات أخرى لتحويل حقول المبالغ
export const supplierMoneyHelpers = { toMinor, fromMinor };
