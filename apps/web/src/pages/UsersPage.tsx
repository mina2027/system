import { useEffect, useState } from 'react';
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
import { ActiveBadge, AsyncBlock, StatusBadge } from '../components/common';
import { useDebounced } from '../lib/hooks';
import { formatDateTime, formatNumber, permissionLabel, roleLabel, statusLabel } from '../lib/format';
import { useBranches } from '../lib/branches';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface UserRow {
  id: string;
  username: string;
  fullName: string;
  email: string;
  phone: string;
  roleCodes: string[];
  branchIds: string[];
  isActive: boolean;
  mustChangePassword: boolean;
  mfaEnabled: boolean;
  posPinSet: boolean;
  lastLoginAt: string | null;
  lockedUntil: string | null;
  createdAt: string;
}

interface RoleRow {
  id: string;
  code: string;
  name: string;
  description: string;
  permissions: string[];
  isSystem: boolean;
  createdAt: string;
}

const PERMISSION_GROUPS: Record<string, string[]> = {
  'لوحة المعلومات والتقارير': ['dashboard.view', 'reports.view', 'reports.export'],
  'المبيعات والعملاء': ['sales.read', 'sales.create', 'sales.void', 'sales.return', 'sales.return.approve', 'customers.read', 'customers.write'],
  'المخزون والمخصصات': ['inventory.read', 'inventory.adjust', 'inventory.transfer', 'inventory.count', 'allocation.read', 'allocation.issue', 'allocation.revoke'],
  'المشتريات والموردون': ['procurement.read', 'procurement.write', 'procurement.approve', 'procurement.receive', 'suppliers.read', 'suppliers.write'],
  'الكتالوج والأسعار': ['catalog.read', 'catalog.write', 'pricing.read', 'pricing.write', 'pricing.approve'],
  'المحاسبة والنقدية': ['accounting.read', 'accounting.post', 'accounting.close', 'accounting.manage', 'cash.read', 'cash.manage'],
  'الموارد البشرية': ['hr.read', 'hr.write', 'payroll.run'],
  'الملفات والمزامنة': ['files.read', 'files.write', 'files.delete', 'sync.read', 'sync.manage'],
  'الإدارة والنظام': ['users.read', 'users.write', 'roles.read', 'roles.write', 'settings.read', 'settings.write', 'branches.read', 'branches.write', 'devices.read', 'devices.write', 'devices.revoke', 'audit.read'],
};

export function UsersPage() {
  const [tab, setTab] = useState('users');
  return (
    <div className="page-stack">
      <PageHeader title="المستخدمون والصلاحيات" subtitle="إدارة حسابات الموظفين وأدوارهم وصلاحياتهم ونطاق فروعهم" />
      <Tabs
        items={[
          { key: 'users', label: 'المستخدمون' },
          { key: 'roles', label: 'الأدوار' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'users' ? <UsersTab /> : <RolesTab />}
    </div>
  );
}

function UsersTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('users.write');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['users', page, debouncedSearch],
    queryFn: () => api.get<Paginated<UserRow>>('/users', { page, pageSize: 15, search: debouncedSearch || undefined }),
  });

  const unlock = useMutation({
    mutationFn: (id: string) => api.post(`/users/${id}/unlock`),
    onSuccess: () => {
      toast.success('تم فك قفل الحساب');
      void queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث بالاسم أو اسم المستخدم أو البريد…" />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setEditing('new')}>مستخدم جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<UserRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetailId(row.id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا يوجد مستخدمون مطابقون</div>}
            columns={[
              {
                key: 'fullName',
                header: 'المستخدم',
                render: (row) => (
                  <div>
                    <div style={{ fontWeight: 700 }}>{row.fullName}</div>
                    <div className="erp-muted ltr" style={{ fontSize: 12 }}>{row.username}</div>
                  </div>
                ),
              },
              { key: 'roleCodes', header: 'الأدوار', render: (row) => <div className="tag-list">{row.roleCodes.map((code) => <Badge key={code} tone="info">{roleLabel(code)}</Badge>)}</div> },
              { key: 'isActive', header: 'الحالة', render: (row) => (row.lockedUntil && new Date(row.lockedUntil).getTime() > Date.now() ? <Badge tone="danger">مقفل مؤقتاً</Badge> : <ActiveBadge active={row.isActive} />) },
              { key: 'mfaEnabled', header: 'التحقق الثنائي', render: (row) => (row.mfaEnabled ? <Badge tone="success">مفعّل</Badge> : <span className="erp-muted">غير مفعّل</span>) },
              { key: 'posPinSet', header: 'رمز نقطة البيع', render: (row) => (row.posPinSet ? 'مُعيَّن' : '—') },
              { key: 'lastLoginAt', header: 'آخر دخول', render: (row) => (row.lastLoginAt ? formatDateTime(row.lastLoginAt) : '—') },
              {
                key: 'actions',
                header: 'إجراءات',
                render: (row) => (
                  <div className="inline-actions" onClick={(event) => event.stopPropagation()}>
                    {canWrite ? <Button size="sm" variant="secondary" onClick={() => setEditing(row)}>تعديل</Button> : null}
                    {canWrite && row.lockedUntil && new Date(row.lockedUntil).getTime() > Date.now() ? (
                      <Button size="sm" variant="secondary" loading={unlock.isPending} onClick={() => unlock.mutate(row.id)}>فك القفل</Button>
                    ) : null}
                  </div>
                ),
              },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {editing ? (
        <UserFormModal
          user={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void queryClient.invalidateQueries({ queryKey: ['users'] });
            toast.success('تم حفظ بيانات المستخدم');
          }}
        />
      ) : null}

      {detailId ? (
        <UserDetailModal
          userId={detailId}
          onClose={() => setDetailId(null)}
          onEdit={(user) => { setDetailId(null); setEditing(user); }}
        />
      ) : null}
    </div>
  );
}

function UserFormModal({ user, onClose, onSaved }: { user: UserRow | null; onClose: () => void; onSaved: () => void }) {
  const hasPermission = useAuth((state) => state.hasPermission);
  const canReadRoles = hasPermission('roles.read');
  const canReadBranches = hasPermission('branches.read');
  const rolesQuery = useQuery({
    queryKey: ['roles'],
    queryFn: () => api.get<RoleRow[]>('/roles'),
    enabled: canReadRoles,
  });
  const branchesQuery = useBranches();
  const isAdminTarget = Boolean(user?.roleCodes.includes('admin'));

  const [username, setUsername] = useState(user?.username ?? '');
  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [password, setPassword] = useState('');
  const [roleCodes, setRoleCodes] = useState<string[]>(user?.roleCodes ?? []);
  const [branchIds, setBranchIds] = useState<string[]>(user?.branchIds ?? []);
  const [isActive, setIsActive] = useState(user?.isActive ?? true);
  const [posPin, setPosPin] = useState('');
  const [error, setError] = useState('');

  const branchList = branchesQuery.branches ?? [];
  const roleList = rolesQuery.data ?? [];
  const roleOptions = roleList.length > 0 ? roleList.map((role) => role.code) : roleCodes;

  useEffect(() => {
    if (user && branchesQuery.branches.length > 0 && branchIds.length === 0 && user.branchIds.length === 0) {
      // keep empty
    }
  }, [user, branchesQuery.branches.length, branchIds.length]);

  const toggle = (list: string[], value: string, setter: (next: string[]) => void) => {
    setter(list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  };

  const mutation = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = {
        fullName: fullName.trim(),
        email: email.trim() || undefined,
        phone: phone.trim() || undefined,
        roleCodes,
        branchIds,
        isActive,
      };
      if (posPin.trim() !== '') payload.posPin = posPin.trim();
      if (!user) {
        payload.username = username.trim();
        payload.password = password;
      } else if (password !== '') {
        payload.password = password;
      }
      return user ? api.patch(`/users/${user.id}`, payload) : api.post('/users', payload);
    },
    onSuccess: onSaved,
    onError: (err) => setError(errorMessage(err)),
  });

  const submit = () => {
    setError('');
    if (!user && !/^[A-Za-z0-9_.-]{3,40}$/.test(username.trim())) { setError('اسم المستخدم مطلوب (3 أحرف على الأقل، حروف إنجليزية وأرقام و _ . -)'); return; }
    if (fullName.trim().length < 2) { setError('الاسم الكامل مطلوب'); return; }
    if (!user && password === '') { setError('كلمة المرور مطلوبة للمستخدم الجديد'); return; }
    if (password !== '') {
      if (password.length < 10 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
        setError('كلمة المرور يجب أن تكون 10 أحرف على الأقل وتحتوي حرفاً ورقماً على الأقل');
        return;
      }
    }
    if (roleCodes.length === 0) { setError('اختر دوراً واحداً على الأقل'); return; }
    if (posPin.trim() !== '' && !/^\d{4,6}$/.test(posPin.trim())) { setError('رمز نقطة البيع يجب أن يكون من 4 إلى 6 أرقام'); return; }
    mutation.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={user ? `تعديل المستخدم: ${user.fullName}` : 'مستخدم جديد'}
      size="xl"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} onClick={submit}>حفظ</Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-3">
          <Field label="اسم المستخدم" required hint={user ? 'لا يمكن تغيير اسم المستخدم' : 'حروف إنجليزية وأرقام'} >
            <Input value={username} onChange={(event) => setUsername(event.target.value)} disabled={Boolean(user)} dir="ltr" />
          </Field>
          <Field label="الاسم الكامل" required><Input value={fullName} onChange={(event) => setFullName(event.target.value)} /></Field>
          <Field label={user ? 'كلمة مرور جديدة (اتركها فارغة للإبقاء على الحالية)' : 'كلمة المرور'} required={!user} hint="10 أحرف على الأقل وتحتوي حرفاً ورقماً">
            <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="البريد الإلكتروني"><Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} dir="ltr" /></Field>
          <Field label="الهاتف"><Input value={phone} onChange={(event) => setPhone(event.target.value)} dir="ltr" /></Field>
          <Field label="رمز الدخول لنقطة البيع (4–6 أرقام)" hint={user?.posPinSet ? 'موجود حالياً؛ أدخل رقماً جديداً لتغييره' : 'اختياري — يُستخدم لدخول الكاشير على تطبيق نقطة البيع'}>
            <Input value={posPin} onChange={(event) => setPosPin(event.target.value.replace(/\D/g, '').slice(0, 6))} dir="ltr" inputMode="numeric" />
          </Field>
        </div>

        <div>
          <div className="erp-field__label" style={{ marginBottom: 6 }}>الأدوار <span className="erp-required">*</span></div>
          <div className="permission-checks">
            {roleOptions.map((code) => (
              <Checkbox key={code} label={roleLabel(code)} checked={roleCodes.includes(code)} onChange={() => toggle(roleCodes, code, setRoleCodes)} />
            ))}
          </div>
          {!canReadRoles ? <div className="erp-muted" style={{ fontSize: 12, marginTop: 4 }}>عرض أسماء الأدوار الكاملة يتطلب صلاحية قراءة الأدوار.</div> : null}
        </div>

        {canReadBranches ? (
          <div>
            <div className="erp-field__label" style={{ marginBottom: 6 }}>
              الفروع المسموحة {isAdminTarget ? '(دور المدير يصل لكل الفروع تلقائياً)' : '(اتركها فارغة للوصول لكل الفروع)'}
            </div>
            <div className="permission-checks">
              {branchList.map((branch) => (
                <Checkbox
                  key={branch.id}
                  label={`${branch.name} (${branch.code})`}
                  checked={branchIds.includes(branch.id)}
                  disabled={isAdminTarget}
                  onChange={() => toggle(branchIds, branch.id, setBranchIds)}
                />
              ))}
            </div>
          </div>
        ) : null}

        <Checkbox label="حساب نشط" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

function UserDetailModal({ userId, onClose, onEdit }: { userId: string; onClose: () => void; onEdit: (user: UserRow) => void }) {
  const hasPermission = useAuth((state) => state.hasPermission);
  const query = useQuery({
    queryKey: ['user-detail', userId],
    queryFn: () => api.get<UserRow & { permissions?: string[] }>(`/users/${userId}`),
  });
  const data = query.data;
  return (
    <Modal
      open
      onClose={onClose}
      title={data ? `المستخدم: ${data.fullName}` : 'تفاصيل المستخدم'}
      size="lg"
      footer={
        <>
          {hasPermission('users.write') && data ? <Button variant="secondary" onClick={() => onEdit(data)}>تعديل</Button> : null}
          <Button onClick={onClose}>إغلاق</Button>
        </>
      }
    >
      <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} compact>
        {data ? (
          <div className="page-stack">
            <div className="detail-grid">
              <KeyValue label="اسم المستخدم"><span className="ltr">{data.username}</span></KeyValue>
              <KeyValue label="الاسم الكامل">{data.fullName}</KeyValue>
              <KeyValue label="الحالة"><ActiveBadge active={data.isActive} /></KeyValue>
              <KeyValue label="البريد الإلكتروني"><span className="ltr">{data.email || '—'}</span></KeyValue>
              <KeyValue label="الهاتف"><span className="ltr">{data.phone || '—'}</span></KeyValue>
              <KeyValue label="الأدوار"><div className="tag-list">{data.roleCodes.map((code) => <Badge key={code} tone="info">{roleLabel(code)}</Badge>)}</div></KeyValue>
              <KeyValue label="التحقق الثنائي">{data.mfaEnabled ? 'مفعّل' : 'غير مفعّل'}</KeyValue>
              <KeyValue label="رمز نقطة البيع">{data.posPinSet ? 'مُعيَّن' : 'غير مُعيَّن'}</KeyValue>
              <KeyValue label="يجب تغيير كلمة المرور">{data.mustChangePassword ? 'نعم' : 'لا'}</KeyValue>
              <KeyValue label="آخر دخول">{data.lastLoginAt ? formatDateTime(data.lastLoginAt) : '—'}</KeyValue>
              <KeyValue label="مقفل حتى">{data.lockedUntil && new Date(data.lockedUntil).getTime() > Date.now() ? formatDateTime(data.lockedUntil) : '—'}</KeyValue>
              <KeyValue label="تاريخ الإنشاء">{formatDateTime(data.createdAt)}</KeyValue>
              <KeyValue label="عدد الفروع المصرح بها">{formatNumber(data.branchIds?.length ?? 0)}</KeyValue>
            </div>
            {data.permissions ? (
              <div>
                <div className="erp-field__label" style={{ marginBottom: 6 }}>الصلاحيات الفعلية ({formatNumber(data.permissions.length)})</div>
                <div className="tag-list">
                  {data.permissions.map((permission) => (
                    <Badge key={permission} tone="neutral">{permissionLabel(permission)}</Badge>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </AsyncBlock>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// الأدوار
// ---------------------------------------------------------------------------

function RolesTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('roles.write');
  const [editing, setEditing] = useState<RoleRow | 'new' | null>(null);
  const [deleting, setDeleting] = useState<RoleRow | null>(null);

  const query = useQuery({
    queryKey: ['roles'],
    queryFn: () => api.get<RoleRow[]>('/roles'),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['roles'] });
    void queryClient.invalidateQueries({ queryKey: ['users'] });
  };

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <span className="erp-muted" style={{ fontSize: 13 }}>الأدوار النظامية محمية من الحذف، ويمكن تعديل صلاحيات الأدوار المخصصة.</span>
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setEditing('new')}>دور جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<RoleRow>
            rows={query.data ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد أدوار</div>}
            columns={[
              {
                key: 'name',
                header: 'الدور',
                render: (row) => (
                  <div>
                    <div style={{ fontWeight: 700 }}>{row.name} {row.isSystem ? <Badge tone="neutral">نظامي</Badge> : null}</div>
                    <div className="erp-muted ltr" style={{ fontSize: 12 }}>{row.code}</div>
                  </div>
                ),
              },
              { key: 'description', header: 'الوصف', render: (row) => row.description || '—' },
              { key: 'permissions', header: 'عدد الصلاحيات', align: 'end', render: (row) => <span className="num">{formatNumber(row.permissions.length)}</span> },
              {
                key: 'actions',
                header: 'إجراءات',
                render: (row) => (
                  <div className="inline-actions">
                    {canWrite ? (
                      <Button size="sm" variant="secondary" disabled={row.code === 'admin'} onClick={() => setEditing(row)}>تعديل الصلاحيات</Button>
                    ) : null}
                    {canWrite && !row.isSystem ? (
                      <Button size="sm" variant="ghost" onClick={() => setDeleting(row)}>حذف</Button>
                    ) : null}
                  </div>
                ),
              },
            ]}
          />
        </AsyncBlock>
      </Card>

      {editing ? (
        <RoleFormModal
          role={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            invalidate();
            toast.success('تم حفظ الدور');
          }}
        />
      ) : null}

      {deleting ? (
        <Modal
          open
          onClose={() => setDeleting(null)}
          title={`حذف الدور: ${deleting.name}`}
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setDeleting(null)}>تراجع</Button>
              <Button
                variant="danger"
                onClick={() => {
                  void api
                    .delete(`/roles/${deleting.id}`)
                    .then(() => {
                      toast.success('تم حذف الدور');
                      setDeleting(null);
                      invalidate();
                    })
                    .catch((err) => {
                      toast.error(errorMessage(err));
                      setDeleting(null);
                    });
                }}
              >
                تأكيد الحذف
              </Button>
            </>
          }
        >
          <p style={{ margin: 0 }}>لا يمكن حذف دور مستخدم حالياً أو دور نظامي.</p>
        </Modal>
      ) : null}
    </div>
  );
}

function RoleFormModal({ role, onClose, onSaved }: { role: RoleRow | null; onClose: () => void; onSaved: () => void }) {
  const [code, setCode] = useState(role?.code ?? '');
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [permissions, setPermissions] = useState<string[]>(role?.permissions ?? []);
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () => {
      if (role) return api.patch(`/roles/${role.id}`, { name: name.trim(), description: description.trim() || undefined, permissions });
      return api.post('/roles', { code: code.trim().toLowerCase(), name: name.trim(), description: description.trim() || undefined, permissions });
    },
    onSuccess: onSaved,
    onError: (err) => setError(errorMessage(err)),
  });

  const toggle = (permission: string) => {
    setPermissions((current) => (current.includes(permission) ? current.filter((item) => item !== permission) : [...current, permission]));
  };
  const toggleGroup = (groupPermissions: string[]) => {
    const allSelected = groupPermissions.every((permission) => permissions.includes(permission));
    setPermissions((current) =>
      allSelected ? current.filter((item) => !groupPermissions.includes(item)) : Array.from(new Set([...current, ...groupPermissions])),
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={role ? `تعديل الدور: ${role.name}` : 'دور جديد'}
      size="xl"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (!role && !/^[a-z][a-z0-9_]{1,39}$/.test(code.trim().toLowerCase())) { setError('رمز الدور يجب أن يبدأ بحرف إنجليزي ويحتوي حروفاً صغيرة وأرقاماً و _ فقط'); return; }
              if (name.trim().length < 2) { setError('اسم الدور مطلوب'); return; }
              if (permissions.length === 0) { setError('اختر صلاحية واحدة على الأقل'); return; }
              mutation.mutate();
            }}
          >
            حفظ الدور
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div className="erp-grid-3">
          <Field label="رمز الدور" required hint={role ? 'لا يمكن تغيير الرمز' : 'حروف إنجليزية صغيرة وأرقام و _'}>
            <Input value={code} onChange={(event) => setCode(event.target.value)} disabled={Boolean(role)} dir="ltr" placeholder="sales_supervisor" />
          </Field>
          <Field label="اسم الدور" required><Input value={name} onChange={(event) => setName(event.target.value)} /></Field>
          <Field label="الوصف"><Input value={description} onChange={(event) => setDescription(event.target.value)} /></Field>
        </div>

        <div className="erp-muted" style={{ fontSize: 12.5 }}>
          الصلاحيات المحددة: {formatNumber(permissions.length)}
          {' · '}
          <button type="button" className="erp-link" onClick={() => setPermissions([])}>مسح الكل</button>
        </div>

        {Object.entries(PERMISSION_GROUPS).map(([groupName, groupPermissions]) => (
          <div key={groupName}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span className="erp-field__label" style={{ margin: 0 }}>{groupName}</span>
              <Button size="sm" variant="ghost" onClick={() => toggleGroup(groupPermissions)}>
                {groupPermissions.every((permission) => permissions.includes(permission)) ? 'إلغاء تحديد المجموعة' : 'تحديد المجموعة كاملة'}
              </Button>
            </div>
            <div className="permission-checks">
              {groupPermissions.map((permission) => (
                <Checkbox key={permission} label={permissionLabel(permission)} checked={permissions.includes(permission)} onChange={() => toggle(permission)} />
              ))}
            </div>
          </div>
        ))}

        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}

void statusLabel;
