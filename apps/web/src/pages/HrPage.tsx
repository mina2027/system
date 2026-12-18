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
import { AsyncBlock, StatusBadge } from '../components/common';
import { useDebounced } from '../lib/hooks';
import { formatDate, formatDateTime, formatMoney, formatNumber, fromMinor, paymentMethodLabel, toMinor, todayInput } from '../lib/format';
import { useBranchOptions } from '../lib/branches';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface DepartmentRow {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

interface EmployeeRow {
  id: string;
  code: string;
  fullName: string;
  nationalId: string;
  phone: string;
  email: string;
  branchId: string;
  departmentId: string;
  position: string;
  hireDate: string | null;
  salaryMinor: number;
  status: string;
  address: string;
  createdAt: string;
}

interface AttendanceRow {
  id: string;
  employeeId: string;
  employeeName: string;
  date: string;
  checkIn: string;
  checkOut: string;
  status: string;
  notes: string;
}

interface LeaveRow {
  id: string;
  employeeId: string;
  employeeName: string;
  type: string;
  fromDate: string;
  toDate: string;
  days: number;
  reason: string;
  status: string;
  decidedByName: string;
  decidedAt: string | null;
  createdAt: string;
}

interface PayrollRunRow {
  id: string;
  month: string;
  totalMinor: number;
  status: string;
  notes: string;
  createdByName: string;
  journalEntryId: string;
  linesCount: number;
  createdAt: string;
}

interface PayrollLine {
  employeeId: string;
  code: string;
  fullName: string;
  baseSalaryMinor: number;
  deductionsMinor: number;
  netMinor: number;
}

interface PayrollRunDetail extends PayrollRunRow {
  lines: PayrollLine[];
}

const LEAVE_TYPES: Record<string, string> = {
  annual: 'سنوية',
  sick: 'مرضية',
  unpaid: 'بدون أجر',
  other: 'أخرى',
};

const ATTENDANCE_LABELS: Record<string, string> = {
  present: 'حاضر',
  absent: 'غائب',
  late: 'متأخر',
  leave: 'في إجازة',
};

export function HrPage() {
  const [tab, setTab] = useState('employees');
  return (
    <div className="page-stack">
      <PageHeader title="الموارد البشرية" subtitle="ملفات الموظفين والأقسام، الحضور والانصراف، الإجازات، ومسير الرواتب الشهري" />
      <Tabs
        items={[
          { key: 'employees', label: 'الموظفون' },
          { key: 'departments', label: 'الأقسام' },
          { key: 'attendance', label: 'الحضور والانصراف' },
          { key: 'leaves', label: 'الإجازات' },
          { key: 'payroll', label: 'مسير الرواتب' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'employees' ? <EmployeesTab /> : null}
      {tab === 'departments' ? <DepartmentsTab /> : null}
      {tab === 'attendance' ? <AttendanceTab /> : null}
      {tab === 'leaves' ? <LeavesTab /> : null}
      {tab === 'payroll' ? <PayrollTab /> : null}
    </div>
  );
}

function useDepartments() {
  return useQuery({ queryKey: ['hr-departments'], queryFn: () => api.get<DepartmentRow[]>('/hr/departments'), staleTime: 60_000 });
}

// ---------------------------------------------------------------------------
// الموظفون
// ---------------------------------------------------------------------------

function EmployeesTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('hr.write');
  const departments = useDepartments().data ?? [];
  const branchOptions = useBranchOptions();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [status, setStatus] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [editing, setEditing] = useState<EmployeeRow | 'new' | null>(null);

  const query = useQuery({
    queryKey: ['employees', page, debouncedSearch, status, departmentId],
    queryFn: () =>
      api.get<Paginated<EmployeeRow>>('/hr/employees', {
        page,
        pageSize: 15,
        search: debouncedSearch || undefined,
        status: status || undefined,
        departmentId: departmentId || undefined,
      }),
  });

  const deptName = (id: string) => departments.find((dept) => dept.id === id)?.name ?? '—';
  const branchName = (id: string) => branchOptions.find((option) => option.value === id)?.label ?? '—';

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث بالاسم أو الكود أو الهاتف…" />
          <Select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            placeholder="كل الحالات"
            options={[
              { value: 'active', label: 'على رأس العمل' },
              { value: 'on_leave', label: 'في إجازة' },
              { value: 'terminated', label: 'منتهي الخدمة' },
            ]}
          />
          <Select
            value={departmentId}
            onChange={(event) => { setDepartmentId(event.target.value); setPage(1); }}
            placeholder="كل الأقسام"
            options={departments.map((dept) => ({ value: dept.id, label: dept.name }))}
          />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setEditing('new')}>موظف جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<EmployeeRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => (canWrite ? setEditing(row) : undefined)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا يوجد موظفون مطابقون</div>}
            columns={[
              {
                key: 'fullName',
                header: 'الموظف',
                render: (row) => (
                  <div>
                    <div style={{ fontWeight: 700 }}>{row.fullName}</div>
                    <div className="erp-muted ltr" style={{ fontSize: 12 }}>{row.code}</div>
                  </div>
                ),
              },
              { key: 'position', header: 'الوظيفة', render: (row) => row.position || '—' },
              { key: 'department', header: 'القسم', render: (row) => deptName(row.departmentId) },
              { key: 'branch', header: 'الفرع', render: (row) => (row.branchId ? branchName(row.branchId) : '—') },
              { key: 'phone', header: 'الهاتف', render: (row) => <span className="ltr">{row.phone || '—'}</span> },
              { key: 'salaryMinor', header: 'الراتب الأساسي', align: 'end', render: (row) => <span className="num">{formatMoney(row.salaryMinor)}</span> },
              { key: 'hireDate', header: 'تاريخ التعيين', render: (row) => (row.hireDate ? formatDate(row.hireDate) : '—') },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {editing ? (
        <EmployeeModal
          employee={editing === 'new' ? null : editing}
          departments={departments}
          branchOptions={branchOptions}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            void queryClient.invalidateQueries({ queryKey: ['employees'] });
            toast.success('تم حفظ بيانات الموظف');
          }}
        />
      ) : null}
    </div>
  );
}

function EmployeeModal({
  employee,
  departments,
  branchOptions,
  onClose,
  onDone,
}: {
  employee: EmployeeRow | null;
  departments: DepartmentRow[];
  branchOptions: Array<{ value: string; label: string }>;
  onClose: () => void;
  onDone: () => void;
}) {
  const [fullName, setFullName] = useState(employee?.fullName ?? '');
  const [code, setCode] = useState(employee?.code ?? '');
  const [nationalId, setNationalId] = useState(employee?.nationalId ?? '');
  const [phone, setPhone] = useState(employee?.phone ?? '');
  const [email, setEmail] = useState(employee?.email ?? '');
  const [branchId, setBranchId] = useState(employee?.branchId ?? '');
  const [departmentId, setDepartmentId] = useState(employee?.departmentId ?? '');
  const [position, setPosition] = useState(employee?.position ?? '');
  const [hireDate, setHireDate] = useState(employee?.hireDate ? employee.hireDate.slice(0, 10) : '');
  const [salary, setSalary] = useState(fromMinor(employee?.salaryMinor ?? 0));
  const [status, setStatus] = useState(employee?.status ?? 'active');
  const [address, setAddress] = useState(employee?.address ?? '');
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = {
        code: code.trim() || undefined,
        fullName: fullName.trim(),
        nationalId: nationalId.trim() || undefined,
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
        branchId: branchId || undefined,
        departmentId: departmentId || undefined,
        position: position.trim() || undefined,
        hireDate: hireDate || undefined,
        salaryMinor: toMinor(salary),
        status,
        address: address.trim() || undefined,
      };
      return employee ? api.patch(`/hr/employees/${employee.id}`, payload) : api.post('/hr/employees', payload);
    },
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={employee ? `تعديل الموظف: ${employee.fullName}` : 'موظف جديد'}
      size="lg"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (fullName.trim().length < 2) { setError('اسم الموظف مطلوب'); return; }
              if (toMinor(salary) < 0) { setError('الراتب لا يمكن أن يكون سالباً'); return; }
              mutation.mutate();
            }}
          >
            حفظ
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-3">
          <Field label="الاسم الكامل" required><Input value={fullName} onChange={(event) => setFullName(event.target.value)} /></Field>
          <Field label="كود الموظف (تلقائي إن تُرك فارغاً)"><Input value={code} onChange={(event) => setCode(event.target.value)} dir="ltr" /></Field>
          <Field label="الرقم القومي"><Input value={nationalId} onChange={(event) => setNationalId(event.target.value)} dir="ltr" /></Field>
          <Field label="الهاتف"><Input value={phone} onChange={(event) => setPhone(event.target.value)} dir="ltr" /></Field>
          <Field label="البريد الإلكتروني"><Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} dir="ltr" /></Field>
          <Field label="القسم">
            <Select value={departmentId} onChange={(event) => setDepartmentId(event.target.value)} placeholder="بدون قسم" options={departments.map((dept) => ({ value: dept.id, label: dept.name }))} />
          </Field>
          <Field label="الوظيفة"><Input value={position} onChange={(event) => setPosition(event.target.value)} /></Field>
          <Field label="الفرع">
            <Select value={branchId} onChange={(event) => setBranchId(event.target.value)} placeholder="بدون فرع" options={branchOptions} />
          </Field>
          <Field label="تاريخ التعيين"><Input type="date" value={hireDate} onChange={(event) => setHireDate(event.target.value)} /></Field>
          <Field label="الراتب الأساسي الشهري (ج.م)" required>
            <Input type="number" min={0} step="0.01" value={salary} onChange={(event) => setSalary(event.target.value)} />
          </Field>
          <Field label="الحالة">
            <Select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
              options={[
                { value: 'active', label: 'على رأس العمل' },
                { value: 'on_leave', label: 'في إجازة' },
                { value: 'terminated', label: 'منتهي الخدمة' },
              ]}
            />
          </Field>
        </div>
        <Field label="العنوان"><Input value={address} onChange={(event) => setAddress(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// الأقسام
// ---------------------------------------------------------------------------

function DepartmentsTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('hr.write');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const query = useDepartments();

  const mutation = useMutation({
    mutationFn: () => api.post('/hr/departments', { name: name.trim(), code: code.trim() || undefined }),
    onSuccess: () => {
      toast.success('تم إضافة القسم');
      setName('');
      setCode('');
      setError('');
      void queryClient.invalidateQueries({ queryKey: ['hr-departments'] });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div className="page-stack">
      {canWrite ? (
        <Card title="إضافة قسم جديد">
          <div className="erp-grid-3" style={{ alignItems: 'end' }}>
            <Field label="اسم القسم" required><Input value={name} onChange={(event) => setName(event.target.value)} placeholder="مثال: المبيعات" /></Field>
            <Field label="الكود (اختياري)"><Input value={code} onChange={(event) => setCode(event.target.value)} dir="ltr" /></Field>
            <div>
              <Button
                loading={mutation.isPending}
                onClick={() => {
                  setError('');
                  if (name.trim().length < 2) { setError('اسم القسم مطلوب'); return; }
                  mutation.mutate();
                }}
              >
                إضافة القسم
              </Button>
            </div>
          </div>
          {error ? <div className="form-error" style={{ marginTop: 10 }}>{error}</div> : null}
        </Card>
      ) : null}
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<DepartmentRow>
            rows={query.data ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد أقسام</div>}
            columns={[
              { key: 'code', header: 'الكود', render: (row) => <span className="ltr">{row.code || '—'}</span> },
              { key: 'name', header: 'اسم القسم', render: (row) => <span style={{ fontWeight: 700 }}>{row.name}</span> },
              { key: 'isActive', header: 'الحالة', render: (row) => <Badge tone={row.isActive ? 'success' : 'neutral'}>{row.isActive ? 'نشط' : 'غير نشط'}</Badge> },
            ]}
          />
        </AsyncBlock>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// الحضور والانصراف
// ---------------------------------------------------------------------------

function AttendanceTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('hr.write');
  const [page, setPage] = useState(1);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const employeesQuery = useQuery({ queryKey: ['employees-options'], queryFn: () => api.get<Paginated<EmployeeRow>>('/hr/employees', { page: 1, pageSize: 100 }), staleTime: 60_000 });
  const employees = employeesQuery.data?.items ?? [];

  const query = useQuery({
    queryKey: ['attendance', page, from, to, employeeId],
    queryFn: () =>
      api.get<Paginated<AttendanceRow>>('/hr/attendance', {
        page,
        pageSize: 20,
        from: from || undefined,
        to: to || undefined,
        employeeId: employeeId || undefined,
      }),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select value={employeeId} onChange={(event) => { setEmployeeId(event.target.value); setPage(1); }} placeholder="كل الموظفين" options={employees.map((e) => ({ value: e.id, label: e.fullName }))} />
          <Input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} aria-label="من تاريخ" style={{ width: 150 }} />
          <Input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} aria-label="إلى تاريخ" style={{ width: 150 }} />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setCreateOpen(true)}>تسجيل حضور</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<AttendanceRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد سجلات حضور</div>}
            columns={[
              { key: 'date', header: 'التاريخ', render: (row) => formatDate(row.date) },
              { key: 'employeeName', header: 'الموظف', render: (row) => <span style={{ fontWeight: 700 }}>{row.employeeName || '—'}</span> },
              { key: 'checkIn', header: 'الحضور', render: (row) => <span className="ltr">{row.checkIn || '—'}</span> },
              { key: 'checkOut', header: 'الانصراف', render: (row) => <span className="ltr">{row.checkOut || '—'}</span> },
              { key: 'status', header: 'الحالة', render: (row) => <Badge tone={row.status === 'present' ? 'success' : row.status === 'absent' ? 'danger' : 'warning'}>{ATTENDANCE_LABELS[row.status] ?? row.status}</Badge> },
              { key: 'notes', header: 'ملاحظات', render: (row) => row.notes || '—' },
            ]}
          />
          <Pagination page={page} pageSize={20} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <AttendanceModal
          employees={employees}
          onClose={() => setCreateOpen(false)}
          onDone={() => {
            setCreateOpen(false);
            void queryClient.invalidateQueries({ queryKey: ['attendance'] });
            toast.success('تم تسجيل الحضور');
          }}
        />
      ) : null}
    </div>
  );
}

function AttendanceModal({
  employees,
  onClose,
  onDone,
}: {
  employees: EmployeeRow[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [employeeId, setEmployeeId] = useState('');
  const [date, setDate] = useState(todayInput());
  const [checkIn, setCheckIn] = useState('');
  const [checkOut, setCheckOut] = useState('');
  const [status, setStatus] = useState('present');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api.post('/hr/attendance', {
        employeeId,
        date,
        checkIn: checkIn || undefined,
        checkOut: checkOut || undefined,
        status,
        notes: notes.trim() || undefined,
      }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="تسجيل حضور وانصراف"
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!employeeId) { setError('اختر الموظف'); return; }
              if (!date) { setError('التاريخ مطلوب'); return; }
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
          <Field label="الموظف" required>
            <Select value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} placeholder="اختر الموظف" options={employees.map((e) => ({ value: e.id, label: `${e.fullName} (${e.code})` }))} />
          </Field>
          <Field label="التاريخ" required><Input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
          <Field label="وقت الحضور (HH:MM)"><Input type="time" value={checkIn} onChange={(event) => setCheckIn(event.target.value)} /></Field>
          <Field label="وقت الانصراف (HH:MM)"><Input type="time" value={checkOut} onChange={(event) => setCheckOut(event.target.value)} /></Field>
          <Field label="الحالة" required>
            <Select value={status} onChange={(event) => setStatus(event.target.value)} options={Object.entries(ATTENDANCE_LABELS).map(([value, label]) => ({ value, label }))} />
          </Field>
        </div>
        <Field label="ملاحظات"><Textarea value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// الإجازات
// ---------------------------------------------------------------------------

function LeavesTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('hr.write');
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [deciding, setDeciding] = useState<{ leave: LeaveRow; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const employeesQuery = useQuery({ queryKey: ['employees-options'], queryFn: () => api.get<Paginated<EmployeeRow>>('/hr/employees', { page: 1, pageSize: 100 }), staleTime: 60_000 });
  const employees = employeesQuery.data?.items ?? [];

  const query = useQuery({
    queryKey: ['leaves', page, status],
    queryFn: () => api.get<Paginated<LeaveRow>>('/hr/leaves', { page, pageSize: 15, status: status || undefined }),
  });

  const decide = useMutation({
    mutationFn: ({ leave, approve }: { leave: LeaveRow; approve: boolean }) =>
      api.post(`/hr/leaves/${leave.id}/decide`, { approve, note: note.trim() || undefined }),
    onSuccess: (_data, vars) => {
      toast.success(vars.approve ? 'تم اعتماد الإجازة' : 'تم رفض طلب الإجازة');
      setDeciding(null);
      setNote('');
      void queryClient.invalidateQueries({ queryKey: ['leaves'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <Select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            placeholder="كل الحالات"
            options={[
              { value: 'pending', label: 'بانتظار البت' },
              { value: 'approved', label: 'معتمدة' },
              { value: 'rejected', label: 'مرفوضة' },
            ]}
          />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setCreateOpen(true)}>طلب إجازة جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<LeaveRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد طلبات إجازة</div>}
            columns={[
              { key: 'employeeName', header: 'الموظف', render: (row) => <span style={{ fontWeight: 700 }}>{row.employeeName || '—'}</span> },
              { key: 'type', header: 'النوع', render: (row) => LEAVE_TYPES[row.type] ?? row.type },
              { key: 'fromDate', header: 'من', render: (row) => formatDate(row.fromDate) },
              { key: 'toDate', header: 'إلى', render: (row) => formatDate(row.toDate) },
              { key: 'days', header: 'الأيام', align: 'center', render: (row) => <span className="num">{formatNumber(row.days)}</span> },
              { key: 'reason', header: 'السبب', render: (row) => row.reason || '—' },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
              { key: 'decidedByName', header: 'بتّ فيه', render: (row) => row.decidedByName || '—' },
              {
                key: 'actions',
                header: 'القرار',
                render: (row) =>
                  row.status === 'pending' && canWrite ? (
                    <div className="inline-actions">
                      <Button size="sm" onClick={() => { setNote(''); setDeciding({ leave: row, approve: true }); }}>اعتماد</Button>
                      <Button size="sm" variant="danger" onClick={() => { setNote(''); setDeciding({ leave: row, approve: false }); }}>رفض</Button>
                    </div>
                  ) : null,
              },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <LeaveModal
          employees={employees}
          onClose={() => setCreateOpen(false)}
          onDone={() => {
            setCreateOpen(false);
            void queryClient.invalidateQueries({ queryKey: ['leaves'] });
            toast.success('تم إرسال طلب الإجازة');
          }}
        />
      ) : null}

      {deciding ? (
        <Modal
          open
          onClose={() => setDeciding(null)}
          title={deciding.approve ? 'اعتماد طلب إجازة' : 'رفض طلب إجازة'}
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setDeciding(null)}>تراجع</Button>
              <Button variant={deciding.approve ? 'primary' : 'danger'} loading={decide.isPending} onClick={() => decide.mutate(deciding)}>
                {deciding.approve ? 'اعتماد' : 'رفض'}
              </Button>
            </>
          }
        >
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="الموظف">{deciding.leave.employeeName}</KeyValue>
              <KeyValue label="النوع">{LEAVE_TYPES[deciding.leave.type] ?? deciding.leave.type}</KeyValue>
              <KeyValue label="المدة">{formatDate(deciding.leave.fromDate)} — {formatDate(deciding.leave.toDate)} ({formatNumber(deciding.leave.days)} يوم)</KeyValue>
            </div>
            <Field label="ملاحظة القرار (اختيارية)"><Textarea value={note} onChange={(event) => setNote(event.target.value)} /></Field>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function LeaveModal({ employees, onClose, onDone }: { employees: EmployeeRow[]; onClose: () => void; onDone: () => void }) {
  const [employeeId, setEmployeeId] = useState('');
  const [type, setType] = useState<'annual' | 'sick' | 'unpaid' | 'other'>('annual');
  const [fromDate, setFromDate] = useState(todayInput());
  const [toDate, setToDate] = useState(todayInput());
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () => api.post('/hr/leaves', { employeeId, type, fromDate, toDate, reason: reason.trim() || undefined }),
    onSuccess: onDone,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="طلب إجازة جديد"
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!employeeId) { setError('اختر الموظف'); return; }
              if (!fromDate || !toDate) { setError('حدد تاريخي البداية والنهاية'); return; }
              if (new Date(fromDate).getTime() > new Date(toDate).getTime()) { setError('تاريخ البداية يجب أن يسبق تاريخ النهاية'); return; }
              mutation.mutate();
            }}
          >
            إرسال الطلب
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-2">
          <Field label="الموظف" required>
            <Select value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} placeholder="اختر الموظف" options={employees.map((e) => ({ value: e.id, label: `${e.fullName} (${e.code})` }))} />
          </Field>
          <Field label="نوع الإجازة" required>
            <Select value={type} onChange={(event) => setType(event.target.value as 'annual' | 'sick' | 'unpaid' | 'other')} options={Object.entries(LEAVE_TYPES).map(([value, label]) => ({ value, label }))} />
          </Field>
          <Field label="من تاريخ" required><Input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></Field>
          <Field label="إلى تاريخ" required><Input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} /></Field>
        </div>
        <Field label="السبب"><Textarea value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// مسير الرواتب
// ---------------------------------------------------------------------------

function PayrollTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canRun = hasPermission('payroll.run');
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const [month, setMonth] = useState(currentMonth);
  const [notes, setNotes] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const query = useQuery({ queryKey: ['payroll'], queryFn: () => api.get<PayrollRunRow[]>('/hr/payroll') });
  const detailQuery = useQuery({
    queryKey: ['payroll-detail', detailId],
    queryFn: () => api.get<PayrollRunDetail>(`/hr/payroll/${detailId}`),
    enabled: Boolean(detailId),
  });

  const runMutation = useMutation({
    mutationFn: () => api.post<{ id: string }>('/hr/payroll', { month, notes: notes.trim() || undefined }),
    onSuccess: () => {
      setConfirmOpen(false);
      setNotes('');
      setError('');
      toast.success('تم إعداد مسير الرواتب وترحيل قيده المحاسبي');
      void queryClient.invalidateQueries({ queryKey: ['payroll'] });
    },
    onError: (err) => {
      setError(errorMessage(err));
      setConfirmOpen(false);
      toast.error(errorMessage(err));
    },
  });

  const runs = query.data ?? [];

  return (
    <div className="page-stack">
      {canRun ? (
        <Card title="إعداد مسير رواتب شهر">
          <div className="erp-grid-3" style={{ alignItems: 'end' }}>
            <Field label="الشهر" required><Input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></Field>
            <Field label="ملاحظات"><Input value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
            <div>
              <Button onClick={() => { setError(''); if (!/^\d{4}-\d{2}$/.test(month)) { setError('اختر الشهر'); return; } setConfirmOpen(true); }}>إعداد المسير</Button>
            </div>
          </div>
          {error ? <div className="form-error" style={{ marginTop: 10 }}>{error}</div> : null}
        </Card>
      ) : null}

      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<PayrollRunRow>
            rows={runs}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetailId(row.id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لم يُعدّ أي مسير رواتب بعد</div>}
            columns={[
              { key: 'month', header: 'الشهر', render: (row) => <span className="ltr" style={{ fontWeight: 700 }}>{row.month}</span> },
              { key: 'linesCount', header: 'عدد الموظفين', align: 'center', render: (row) => formatNumber(row.linesCount) },
              { key: 'totalMinor', header: 'إجمالي الصافي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 700 }}>{formatMoney(row.totalMinor)}</span> },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
              { key: 'createdByName', header: 'أعدّه', render: (row) => row.createdByName || '—' },
              { key: 'createdAt', header: 'تاريخ الإعداد', render: (row) => formatDateTime(row.createdAt) },
            ]}
          />
        </AsyncBlock>
      </Card>

      {confirmOpen ? (
        <Modal
          open
          onClose={() => setConfirmOpen(false)}
          title={`تأكيد إعداد مسير رواتب ${month}`}
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmOpen(false)}>تراجع</Button>
              <Button loading={runMutation.isPending} onClick={() => runMutation.mutate()}>إعداد وترحيل المسير</Button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            سيشمل المسير جميع الموظفين على رأس العمل برواتبهم الأساسية، ويُرحَّل قيد مصروف الرواتب والمستحقات تلقائياً. لا يمكن إعداد أكثر من مسير واحد للشهر نفسه.
          </p>
        </Modal>
      ) : null}

      {detailId ? (
        <Modal
          open
          onClose={() => setDetailId(null)}
          title={detailQuery.data ? `مسير رواتب ${detailQuery.data.month}` : 'تفاصيل مسير الرواتب'}
          size="xl"
          footer={
            <>
              {detailQuery.data ? (
                <Button variant="secondary" onClick={() => window.print()}>طباعة</Button>
              ) : null}
              <Button onClick={() => setDetailId(null)}>إغلاق</Button>
            </>
          }
        >
          <AsyncBlock isLoading={detailQuery.isLoading} error={detailQuery.error} onRetry={() => void detailQuery.refetch()} compact>
            {detailQuery.data ? (
              <div className="page-stack">
                <div className="erp-grid-4">
                  <StatCard label="الشهر" value={<span className="ltr">{detailQuery.data.month}</span>} />
                  <StatCard label="عدد الموظفين" value={formatNumber(detailQuery.data.lines.length)} />
                  <StatCard label="إجمالي الصافي" value={formatMoney(detailQuery.data.totalMinor)} tone="success" />
                  <StatCard label="حالة المسير" value={<StatusBadge status={detailQuery.data.status} />} />
                </div>
                <DataTable<PayrollLine>
                  rows={detailQuery.data.lines}
                  rowKey={(row) => row.employeeId}
                  dense
                  columns={[
                    { key: 'code', header: 'الكود', render: (row) => <span className="ltr">{row.code}</span> },
                    { key: 'fullName', header: 'الموظف', render: (row) => <span style={{ fontWeight: 700 }}>{row.fullName}</span> },
                    { key: 'baseSalaryMinor', header: 'الراتب الأساسي', align: 'end', render: (row) => <span className="num">{formatMoney(row.baseSalaryMinor)}</span> },
                    { key: 'deductionsMinor', header: 'الاستقطاعات', align: 'end', render: (row) => <span className="num">{formatMoney(row.deductionsMinor)}</span> },
                    { key: 'netMinor', header: 'الصافي', align: 'end', render: (row) => <span className="num" style={{ fontWeight: 800 }}>{formatMoney(row.netMinor)}</span> },
                  ]}
                  footer={
                    <tr>
                      <td colSpan={4} style={{ fontWeight: 800 }}>إجمالي الصافي</td>
                      <td className="num" style={{ textAlign: 'end', fontWeight: 800 }}>{formatMoney(detailQuery.data.totalMinor)}</td>
                    </tr>
                  }
                />
                {detailQuery.data.notes ? <div className="erp-muted">ملاحظات: {detailQuery.data.notes}</div> : null}
              </div>
            ) : null}
          </AsyncBlock>
        </Modal>
      ) : null}
    </div>
  );
}

void Badge; void paymentMethodLabel; void useEffect;
