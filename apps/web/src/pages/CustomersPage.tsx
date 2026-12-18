import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Badge,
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
  Tabs,
  Textarea,
  useToast,
} from '@erp/ui';
import { api, errorMessage } from '../api/client';
import { ActiveBadge, AsyncBlock } from '../components/common';
import { useDebounced } from '../lib/hooks';
import { formatDateTime, formatMoney, formatNumber, fromMinor, toMinor } from '../lib/format';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface CustomerGroup {
  id: string;
  name: string;
  discountBp: number;
  isActive: boolean;
}

interface CustomerRow {
  id: string;
  code: string;
  name: string;
  phone: string;
  email: string;
  groupId: string;
  groupName: string;
  creditLimitMinor: number;
  balanceMinor: number;
  loyaltyPoints: number;
  address: string;
  notes: string;
  isActive: boolean;
  createdAt: string;
}

interface LoyaltyRow {
  id: string;
  points: number;
  type: string;
  referenceType: string;
  referenceId: string;
  reason: string;
  balanceAfter: number;
  createdAt: string;
}

export function CustomersPage() {
  const [tab, setTab] = useState('customers');
  return (
    <div className="page-stack">
      <PageHeader title="العملاء" subtitle="ملفات العملاء ومجموعاتهم ونقاط الولاء والأرصدة المدينة" />
      <Tabs
        items={[
          { key: 'customers', label: 'العملاء' },
          { key: 'groups', label: 'مجموعات العملاء' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'customers' ? <CustomersTab /> : <GroupsTab />}
    </div>
  );
}

function CustomersTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('customers.write');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [active, setActive] = useState('');
  const [editing, setEditing] = useState<CustomerRow | 'new' | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['customers', page, debouncedSearch, active],
    queryFn: () =>
      api.get<Paginated<CustomerRow>>('/customers', {
        page,
        pageSize: 15,
        search: debouncedSearch || undefined,
        active: active || undefined,
      }),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث بالاسم أو الكود أو الهاتف…" />
          <Select
            value={active}
            onChange={(event) => { setActive(event.target.value); setPage(1); }}
            placeholder="كل العملاء"
            options={[
              { value: 'true', label: 'النشطون فقط' },
              { value: 'false', label: 'غير النشطين' },
            ]}
          />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setEditing('new')}>عميل جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<CustomerRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetailId(row.id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا يوجد عملاء مطابقون</div>}
            columns={[
              { key: 'code', header: 'الكود', render: (row) => <span className="ltr">{row.code}</span>, width: '100px' },
              { key: 'name', header: 'الاسم', render: (row) => <span style={{ fontWeight: 700 }}>{row.name}</span> },
              { key: 'phone', header: 'الهاتف', render: (row) => <span className="ltr">{row.phone || '—'}</span> },
              { key: 'groupName', header: 'المجموعة', render: (row) => row.groupName || '—' },
              { key: 'loyaltyPoints', header: 'نقاط الولاء', align: 'end', render: (row) => <span className="num">{formatNumber(row.loyaltyPoints)}</span> },
              { key: 'balanceMinor', header: 'المديونية', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700, color: row.balanceMinor > 0 ? 'var(--erp-danger)' : undefined }}>{formatMoney(row.balanceMinor)}</span> },
              { key: 'creditLimitMinor', header: 'حد الائتمان', align: 'end', render: (row) => <span className="num">{formatMoney(row.creditLimitMinor)}</span> },
              { key: 'isActive', header: 'الحالة', render: (row) => <ActiveBadge active={row.isActive} /> },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {editing ? (
        <CustomerFormModal
          customer={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void queryClient.invalidateQueries({ queryKey: ['customers'] });
            toast.success('تم حفظ بيانات العميل');
          }}
        />
      ) : null}

      {detailId ? (
        <CustomerDetailModal
          customerId={detailId}
          canWrite={canWrite}
          onClose={() => setDetailId(null)}
          onEdit={(customer) => { setDetailId(null); setEditing(customer); }}
          onChanged={() => void queryClient.invalidateQueries({ queryKey: ['customers'] })}
        />
      ) : null}
    </div>
  );
}

function CustomerFormModal({
  customer,
  onClose,
  onSaved,
}: {
  customer: CustomerRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canReadGroups = hasPermission('customers.read');
  const groupsQuery = useQuery({
    queryKey: ['customer-groups'],
    queryFn: () => api.get<CustomerGroup[]>('/customer-groups'),
    enabled: canReadGroups,
  });
  const [name, setName] = useState(customer?.name ?? '');
  const [code, setCode] = useState(customer?.code ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? '');
  const [email, setEmail] = useState(customer?.email ?? '');
  const [groupId, setGroupId] = useState(customer?.groupId ?? '');
  const [creditLimit, setCreditLimit] = useState(fromMinor(customer?.creditLimitMinor ?? 0));
  const [address, setAddress] = useState(customer?.address ?? '');
  const [notes, setNotes] = useState(customer?.notes ?? '');
  const [isActive, setIsActive] = useState(customer?.isActive ?? true);
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        code: code.trim() || undefined,
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
        groupId: groupId || undefined,
        creditLimitMinor: toMinor(creditLimit),
        address: address.trim() || undefined,
        notes: notes.trim() || undefined,
        isActive,
      };
      return customer ? api.patch(`/customers/${customer.id}`, payload) : api.post('/customers', payload);
    },
    onSuccess: onSaved,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={customer ? `تعديل العميل: ${customer.name}` : 'عميل جديد'}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (name.trim().length < 2) { setError('اسم العميل مطلوب'); return; }
              if (toMinor(creditLimit) < 0) { setError('حد الائتمان لا يمكن أن يكون سالباً'); return; }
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
          <Field label="اسم العميل" required><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="الكود (تلقائي إن تُرك فارغاً)"><Input value={code} onChange={(e) => setCode(e.target.value)} dir="ltr" /></Field>
          <Field label="الهاتف"><Input value={phone} onChange={(e) => setPhone(e.target.value)} dir="ltr" /></Field>
          <Field label="البريد الإلكتروني"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" /></Field>
          <Field label="المجموعة">
            <Select
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              placeholder="بدون مجموعة"
              options={(groupsQuery.data ?? []).map((group) => ({
                value: group.id,
                label: `${group.name}${group.discountBp > 0 ? ` — خصم ${formatNumber(group.discountBp / 100)}%` : ''}`,
              }))}
            />
          </Field>
          <Field label="حد الائتمان (ج.م)" hint="صفر يعني البيع النقدي فقط">
            <Input type="number" min={0} step="0.01" value={creditLimit} onChange={(e) => setCreditLimit(e.target.value)} />
          </Field>
        </div>
        <Field label="العنوان"><Input value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
        <Field label="ملاحظات"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <Checkbox label="عميل نشط" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function CustomerDetailModal({
  customerId,
  canWrite,
  onClose,
  onEdit,
  onChanged,
}: {
  customerId: string;
  canWrite: boolean;
  onClose: () => void;
  onEdit: (customer: CustomerRow) => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canReadLoyalty = hasPermission('customers.read');
  const [loyaltyPage, setLoyaltyPage] = useState(1);
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [adjustError, setAdjustError] = useState('');

  const query = useQuery({
    queryKey: ['customer-detail', customerId],
    queryFn: () => api.get<CustomerRow>(`/customers/${customerId}`),
  });
  const loyaltyQuery = useQuery({
    queryKey: ['customer-loyalty', customerId, loyaltyPage],
    queryFn: () => api.get<Paginated<LoyaltyRow>>(`/customers/${customerId}/loyalty`, { page: loyaltyPage, pageSize: 10 }),
    enabled: canReadLoyalty,
  });

  const adjust = useMutation({
    mutationFn: () => api.post('/customers/loyalty/adjust', { customerId, points: Number(points), reason: reason.trim() }),
    onSuccess: () => {
      toast.success('تم تعديل نقاط الولاء');
      setPoints('');
      setReason('');
      void queryClient.invalidateQueries({ queryKey: ['customer-loyalty', customerId] });
      void queryClient.invalidateQueries({ queryKey: ['customer-detail', customerId] });
      onChanged();
    },
    onError: (err) => setAdjustError(errorMessage(err)),
  });

  const data = query.data;
  const submitAdjust = () => {
    setAdjustError('');
    if (!Number.isInteger(Number(points)) || Number(points) === 0) { setAdjustError('أدخل عدد نقاط صحيحاً غير صفري'); return; }
    if (reason.trim().length < 3) { setAdjustError('سبب التعديل مطلوب'); return; }
    adjust.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={data ? `العميل: ${data.name}` : 'تفاصيل العميل'}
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
              <KeyValue label="المجموعة">{data.groupName || '—'}</KeyValue>
              <KeyValue label="العنوان">{data.address || '—'}</KeyValue>
              <KeyValue label="المديونية الحالية"><span className="num" style={{ fontWeight: 800 }}>{formatMoney(data.balanceMinor)}</span></KeyValue>
              <KeyValue label="حد الائتمان"><span className="num">{formatMoney(data.creditLimitMinor)}</span></KeyValue>
              <KeyValue label="نقاط الولاء"><Badge tone="gold">{formatNumber(data.loyaltyPoints)} نقطة</Badge></KeyValue>
              {data.notes ? <KeyValue label="ملاحظات">{data.notes}</KeyValue> : null}
            </div>

            <div>
              <h4 style={{ margin: '0 0 8px' }}>حركة نقاط الولاء</h4>
              {canReadLoyalty ? (
                <AsyncBlock isLoading={loyaltyQuery.isLoading} error={loyaltyQuery.error} onRetry={() => void loyaltyQuery.refetch()} compact>
                  <DataTable<LoyaltyRow>
                    rows={loyaltyQuery.data?.items ?? []}
                    rowKey={(row) => row.id}
                    dense
                    empty={<div style={{ padding: 14, textAlign: 'center' }}>لا توجد حركات نقاط</div>}
                    columns={[
                      { key: 'createdAt', header: 'التاريخ', render: (row) => formatDateTime(row.createdAt) },
                      { key: 'type', header: 'النوع', render: (row) => row.type },
                      { key: 'points', header: 'النقاط', align: 'end', render: (row) => <span className="num" style={{ color: row.points < 0 ? 'var(--erp-danger)' : 'var(--erp-success)', fontWeight: 700 }}>{row.points > 0 ? `+${formatNumber(row.points)}` : formatNumber(row.points)}</span> },
                      { key: 'balanceAfter', header: 'الرصيد بعدها', align: 'end', render: (row) => <span className="num">{formatNumber(row.balanceAfter)}</span> },
                      { key: 'reason', header: 'البيان', render: (row) => row.reason || '—' },
                    ]}
                  />
                  <Pagination page={loyaltyPage} pageSize={10} total={loyaltyQuery.data?.total ?? 0} onChange={setLoyaltyPage} />
                </AsyncBlock>
              ) : null}
            </div>

            {canWrite ? (
              <div className="erp-grid-3" style={{ alignItems: 'end' }}>
                <Field label="تعديل النقاط (+ إضافة / − خصم)">
                  <Input type="number" step={1} value={points} onChange={(e) => setPoints(e.target.value)} placeholder="مثال: 50 أو -20" />
                </Field>
                <Field label="سبب التعديل" required>
                  <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثال: تسوية نقاط ترحيبية" />
                </Field>
                <div>
                  <Button loading={adjust.isPending} onClick={submitAdjust}>تطبيق التعديل</Button>
                </div>
                {adjustError ? <div className="form-error" style={{ gridColumn: '1 / -1' }}>{adjustError}</div> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </AsyncBlock>
    </Modal>
  );
}

function GroupsTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('customers.write');
  const [editing, setEditing] = useState<CustomerGroup | 'new' | null>(null);

  const query = useQuery({
    queryKey: ['customer-groups'],
    queryFn: () => api.get<CustomerGroup[]>('/customer-groups'),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <span className="erp-muted" style={{ fontSize: 13 }}>تُطبَّق نسبة خصم المجموعة تلقائياً على مبيعات العملاء التابعين لها.</span>
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setEditing('new')}>مجموعة جديدة</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<CustomerGroup>
            rows={query.data ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد مجموعات عملاء</div>}
            columns={[
              { key: 'name', header: 'اسم المجموعة', render: (row) => <span style={{ fontWeight: 700 }}>{row.name}</span> },
              { key: 'discountBp', header: 'نسبة الخصم', align: 'end', render: (row) => <span className="num">{formatNumber(row.discountBp / 100, undefined, { maximumFractionDigits: 2 })}%</span> },
              { key: 'isActive', header: 'الحالة', render: (row) => <ActiveBadge active={row.isActive} /> },
              {
                key: 'actions',
                header: 'إجراءات',
                width: '120px',
                render: (row) =>
                  canWrite ? (
                    <Button size="sm" variant="secondary" onClick={(event) => { event.stopPropagation(); setEditing(row); }}>تعديل</Button>
                  ) : null,
              },
            ]}
          />
        </AsyncBlock>
      </Card>
      {editing ? (
        <GroupFormModal
          group={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void queryClient.invalidateQueries({ queryKey: ['customer-groups'] });
            toast.success('تم حفظ المجموعة');
          }}
        />
      ) : null}
    </div>
  );
}

function GroupFormModal({ group, onClose, onSaved }: { group: CustomerGroup | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(group?.name ?? '');
  const [discountPercent, setDiscountPercent] = useState(String((group?.discountBp ?? 0) / 100));
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: () => {
      const payload = { name: name.trim(), discountBp: Math.round(Number(discountPercent) * 100) };
      return group ? api.patch(`/customer-groups/${group.id}`, payload) : api.post('/customer-groups', payload);
    },
    onSuccess: onSaved,
    onError: (err) => setError(errorMessage(err)),
  });
  const percent = Number(discountPercent);

  return (
    <Modal
      open
      onClose={onClose}
      title={group ? `تعديل المجموعة: ${group.name}` : 'مجموعة عملاء جديدة'}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (name.trim().length < 2) { setError('اسم المجموعة مطلوب'); return; }
              if (!Number.isFinite(percent) || percent < 0 || percent > 100) { setError('نسبة الخصم يجب أن تكون بين 0 و 100'); return; }
              mutation.mutate();
            }}
          >
            حفظ
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <Field label="اسم المجموعة" required><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="نسبة الخصم %" hint="مثال: 10 تعني خصماً بنسبة 10%">
          <Input type="number" min={0} max={100} step="0.01" value={discountPercent} onChange={(e) => setDiscountPercent(e.target.value)} />
        </Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}
