import { useEffect, useMemo, useRef, useState } from 'react';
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
  StatCard,
  Tabs,
  Textarea,
  useToast,
} from '@erp/ui';
import { api, apiBlob, apiDownload, apiUploadChunk, errorMessage, saveBlob } from '../api/client';
import { AsyncBlock, StatusBadge } from '../components/common';
import { useDebounced } from '../lib/hooks';
import { fileCategoryLabel, formatDateTime, formatNumber, formatSize } from '../lib/format';
import { useBranchOptions } from '../lib/branches';
import { branchQuery, useUi } from '../store/ui';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface FileThumbnail {
  size: string;
  mimeType: string;
  width?: number;
  height?: number;
  bytes?: number;
}

interface FileRow {
  id: string;
  fileId: string;
  filename: string;
  mimeType: string;
  declaredMimeType: string;
  extension: string;
  sizeBytes: number;
  sha256: string;
  category: string;
  ownerType: string;
  ownerId: string;
  branchId: string;
  version: number;
  status: string;
  scanStatus: string;
  scanEngine: string;
  scannedAt?: string | null;
  processedAt?: string | null;
  thumbnails: FileThumbnail[];
  description: string;
  uploadedByName: string;
  downloadCount: number;
  deletedAt?: string | null;
  deleteReason: string;
  purgedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface FileVersionRow {
  id: string;
  version: number;
  sizeBytes: number;
  sha256: string;
  mimeType: string;
  filename: string;
  changeNote: string;
  isCurrent: boolean;
  uploadedByName: string;
  createdAt: string;
}

interface FileRelationRow {
  id: string;
  entityType: string;
  entityId: string;
  relationType: string;
  createdByName: string;
  createdAt?: string;
}

interface FileDetail extends FileRow {
  versions: FileVersionRow[];
  relations: FileRelationRow[];
}

interface UploadSession {
  uploadId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  chunkSize: number;
  totalChunks: number;
  uploadedChunks: number[];
  missingChunks: number[];
  receivedBytes: number;
  status: string;
  expiresAt: string;
  versionOf: string;
  createdAt: string;
}

interface FileStats {
  byStatus: Array<{ status: string; count: number; bytes: number }>;
  byCategory: Array<{ category: string; count: number; bytes: number }>;
}

interface BackupRow {
  id: string;
  backupId: string;
  type: string;
  status: string;
  startedAt: string;
  completedAt?: string | null;
  fileCount: number;
  totalBytes: number;
  manifestPath: string;
  manifestSha256: string;
  createdByName: string;
  error: string;
  removedAt?: string | null;
}

const FILE_CATEGORIES = [
  'general',
  'product_image',
  'product_document',
  'customer_attachment',
  'supplier_document',
  'purchase_invoice',
  'sales_attachment',
  'employee_document',
  'contract',
  'expense_receipt',
  'return_photo',
  'inventory_attachment',
  'branch_document',
] as const;

const CATEGORY_OPTIONS = FILE_CATEGORIES.map((value) => ({ value, label: fileCategoryLabel(value) }));

const STATUS_OPTIONS = [
  { value: 'quarantined', label: 'في الحجر الصحي' },
  { value: 'scanning', label: 'قيد الفحص' },
  { value: 'active', label: 'نشط' },
  { value: 'infected', label: 'مصاب ببرمجية' },
  { value: 'failed', label: 'فشل' },
  { value: 'deleted', label: 'محذوف (سلة المحذوفات)' },
];

const ENTITY_TYPES = ['product', 'customer', 'supplier', 'invoice', 'purchase_order', 'employee', 'branch', 'expense', 'other'];
const ENTITY_TYPE_LABELS: Record<string, string> = {
  product: 'منتج',
  customer: 'عميل',
  supplier: 'مورد',
  invoice: 'فاتورة مبيعات',
  purchase_order: 'أمر شراء',
  employee: 'موظف',
  branch: 'فرع',
  expense: 'مصروف',
  other: 'أخرى',
};

const THUMB_LABELS: Record<string, string> = {
  small: 'صغيرة',
  medium: 'متوسطة',
  large: 'كبيرة',
};

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function detectMime(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function mergeSession(current: UploadSession, response: Partial<UploadSession>, index: number): UploadSession {
  const uploadedChunks = Array.isArray(response.uploadedChunks)
    ? response.uploadedChunks
    : [...new Set([...current.uploadedChunks, index])].sort((a, b) => a - b);
  const uploadedSet = new Set(uploadedChunks);
  const missingChunks = Array.isArray(response.missingChunks)
    ? response.missingChunks
    : Array.from({ length: current.totalChunks }, (_, i) => i).filter((i) => !uploadedSet.has(i));
  const receivedBytes =
    typeof response.receivedBytes === 'number'
      ? response.receivedBytes
      : current.totalChunks === 0
        ? 0
        : Math.min(current.sizeBytes, uploadedSet.size === current.totalChunks ? current.sizeBytes : uploadedSet.size * current.chunkSize);
  return {
    ...current,
    uploadedChunks,
    missingChunks,
    receivedBytes,
    status: typeof response.status === 'string' ? response.status : current.status,
  };
}

async function uploadMissingChunks(
  initial: UploadSession,
  blob: Blob,
  onSession: (session: UploadSession) => void,
): Promise<UploadSession> {
  let current = initial;
  const pending = [...initial.missingChunks];
  for (const index of pending) {
    const start = index * current.chunkSize;
    const end = Math.min(current.sizeBytes, start + current.chunkSize);
    const chunk = blob.slice(start, end);
    const response = (await apiUploadChunk(current.uploadId, index, chunk)) as Partial<UploadSession>;
    current = mergeSession(current, response, index);
    onSession(current);
  }
  return current;
}

function percentOf(session: UploadSession | null): number {
  if (!session || session.sizeBytes <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((session.receivedBytes / session.sizeBytes) * 100)));
}

function AuthImage({ path, alt, maxHeight = 220 }: { path: string; alt: string; maxHeight?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setUrl(null);
    setFailed(false);
    apiBlob(path)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);

  if (failed) return <span className="erp-muted" style={{ fontSize: 12 }}>تعذر تحميل الصورة</span>;
  if (!url) return <span className="erp-muted" style={{ fontSize: 12 }}>جارٍ تحميل الصورة…</span>;
  return (
    <img
      src={url}
      alt={alt}
      style={{ maxWidth: '100%', maxHeight, borderRadius: 10, border: '1px solid var(--erp-border)', display: 'block' }}
    />
  );
}

export function FilesPage() {
  const [tab, setTab] = useState('library');
  return (
    <div className="page-stack">
      <PageHeader
        title="إدارة الملفات"
        subtitle="رفع مجزأ قابل للاستئناف، فحص الفيروسات والصور المصغرة، الإصدارات والعلاقات، سلة المحذوفات، والنسخ الاحتياطي"
      />
      <Tabs
        items={[
          { key: 'library', label: 'مكتبة الملفات' },
          { key: 'backups', label: 'النسخ الاحتياطي' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'library' ? <LibraryTab /> : null}
      {tab === 'backups' ? <BackupsTab /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// مكتبة الملفات
// ---------------------------------------------------------------------------

function LibraryTab() {
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('files.write');
  const branchId = useUi((state) => state.branchId);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const queryClient = useQueryClient();
  const invalidateFiles = () => {
    void queryClient.invalidateQueries({ queryKey: ['files'] });
    void queryClient.invalidateQueries({ queryKey: ['file-stats'] });
    void queryClient.invalidateQueries({ queryKey: ['file-backups'] });
  };

  const statsQuery = useQuery({
    queryKey: ['file-stats'],
    queryFn: () => api.get<FileStats>('/files/stats'),
  });

  const query = useQuery({
    queryKey: ['files', page, debouncedSearch, category, status, includeDeleted, branchId],
    queryFn: () =>
      api.get<Paginated<FileRow>>('/files', {
        ...branchQuery({
          page,
          pageSize: 15,
          search: debouncedSearch || undefined,
          category: category || undefined,
          status: status || undefined,
          includeDeleted: includeDeleted ? 'true' : undefined,
        }),
      }),
    refetchInterval: (q) =>
      q.state.data?.items?.some((item) => item.status === 'quarantined' || item.status === 'scanning') ? 4000 : false,
  });

  const stats = statsQuery.data;
  const statusMap = useMemo(() => new Map((stats?.byStatus ?? []).map((row) => [row.status, row])), [stats]);
  const activeRow = statusMap.get('active');
  const pendingCount = (statusMap.get('quarantined')?.count ?? 0) + (statusMap.get('scanning')?.count ?? 0);
  const pendingBytes = (statusMap.get('quarantined')?.bytes ?? 0) + (statusMap.get('scanning')?.bytes ?? 0);
  const deletedRow = statusMap.get('deleted');
  const infectedRow = statusMap.get('infected');

  return (
    <div className="page-stack">
      <div className="erp-grid-4">
        <StatCard
          label="ملفات نشطة"
          value={formatNumber(activeRow?.count ?? 0)}
          hint={`الحجم: ${formatSize(activeRow?.bytes ?? 0)}`}
          tone="success"
        />
        <StatCard
          label="قيد الفحص والمعالجة"
          value={formatNumber(pendingCount)}
          hint={`الحجم: ${formatSize(pendingBytes)}`}
          tone={pendingCount > 0 ? 'warning' : 'default'}
        />
        <StatCard
          label="في سلة المحذوفات"
          value={formatNumber(deletedRow?.count ?? 0)}
          hint="تُحذف نهائياً تلقائياً بعد 7 أيام"
          tone={deletedRow && deletedRow.count > 0 ? 'warning' : 'default'}
        />
        <StatCard
          label="ملفات مصابة"
          value={formatNumber(infectedRow?.count ?? 0)}
          hint="معزولة ولا يمكن تنزيلها"
          tone={infectedRow && infectedRow.count > 0 ? 'danger' : 'default'}
        />
      </div>

      <Card>
        <div className="toolbar">
          <SearchField
            value={search}
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
            placeholder="بحث باسم الملف أو الوصف…"
          />
          <Select
            value={category}
            onChange={(event) => {
              setCategory(event.target.value);
              setPage(1);
            }}
            placeholder="كل التصنيفات"
            options={CATEGORY_OPTIONS}
          />
          <Select
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setPage(1);
            }}
            placeholder="كل الحالات"
            options={STATUS_OPTIONS}
          />
          <Checkbox
            label="إظهار المحذوف"
            checked={includeDeleted}
            onChange={(event) => {
              setIncludeDeleted(event.target.checked);
              setPage(1);
            }}
          />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setUploadOpen(true)}>رفع ملف جديد</Button> : null}
        </div>
      </Card>

      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<FileRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            onRowClick={(row) => setDetailId(row.id)}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد ملفات مطابقة</div>}
            columns={[
              {
                key: 'filename',
                header: 'الملف',
                render: (row) => (
                  <div>
                    <div style={{ fontWeight: 700 }}>{row.filename}</div>
                    <div className="erp-muted ltr" style={{ fontSize: 12 }}>{row.mimeType}</div>
                  </div>
                ),
              },
              { key: 'category', header: 'التصنيف', render: (row) => <Badge tone="neutral">{fileCategoryLabel(row.category)}</Badge> },
              { key: 'sizeBytes', header: 'الحجم', align: 'end', render: (row) => <span className="num">{formatSize(row.sizeBytes)}</span> },
              { key: 'version', header: 'الإصدار', align: 'center', render: (row) => <span className="ltr">v{row.version}</span> },
              {
                key: 'status',
                header: 'الحالة',
                render: (row) => (
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <StatusBadge status={row.status} />
                    {row.status === 'active' && row.thumbnails.length > 0 ? <Badge tone="info">صور مصغرة</Badge> : null}
                  </div>
                ),
              },
              { key: 'uploadedByName', header: 'رفعه', render: (row) => row.uploadedByName || '—' },
              { key: 'createdAt', header: 'تاريخ الرفع', render: (row) => formatDateTime(row.createdAt) },
              {
                key: 'actions',
                header: '',
                render: (row) => (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={(event) => {
                      event.stopPropagation();
                      setDetailId(row.id);
                    }}
                  >
                    تفاصيل
                  </Button>
                ),
              },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {uploadOpen ? (
        <UploadModal
          onClose={() => setUploadOpen(false)}
          onUploaded={(file) => {
            setUploadOpen(false);
            invalidateFiles();
            if (file) setDetailId(file.id);
          }}
        />
      ) : null}

      {detailId ? (
        <FileDetailModal
          fileId={detailId}
          onClose={() => setDetailId(null)}
          onChanged={() => {
            invalidateFiles();
          }}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// نافذة الرفع المجزأ
// ---------------------------------------------------------------------------

function UploadModal({
  onClose,
  onUploaded,
}: {
  onClose: () => void;
  onUploaded: (file: FileRow | null) => void;
}) {
  const toast = useToast();
  const defaultBranchId = useUi((state) => state.branchId);
  const branchOptions = useBranchOptions();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState('general');
  const [description, setDescription] = useState('');
  const [branchId, setBranchId] = useState(defaultBranchId || '');
  const [ownerType, setOwnerType] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const [session, setSession] = useState<UploadSession | null>(null);
  const [completedFile, setCompletedFile] = useState<FileRow | null>(null);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const resetSession = () => {
    setSession(null);
    setCompletedFile(null);
    setProgress(0);
    setError('');
  };

  const startOrResume = async () => {
    setError('');
    if (!file) {
      setError('اختر ملفاً للرفع أولاً');
      return;
    }
    if (file.size <= 0) {
      setError('حجم الملف غير صالح');
      return;
    }
    if (ownerId.trim() && !/^[a-f0-9]{24}$/i.test(ownerId.trim())) {
      setError('معرّف الكيان المرتبط يجب أن يكون ObjectId صالحاً (24 خانة)');
      return;
    }
    setBusy(true);
    try {
      let active: UploadSession;
      if (session) {
        active = await api.get<UploadSession>(`/files/uploads/${encodeURIComponent(session.uploadId)}`);
      } else {
        active = await api.post<UploadSession>('/files/uploads/init', {
          filename: file.name,
          mimeType: detectMime(file),
          sizeBytes: file.size,
          category,
          description: description.trim() || undefined,
          branchId: branchId || undefined,
          ownerType: ownerType || undefined,
          ownerId: ownerId.trim() || undefined,
        });
      }
      setSession(active);
      setProgress(percentOf(active));
      active = await uploadMissingChunks(active, file, (next) => {
        setSession(next);
        setProgress(percentOf(next));
      });
      if (active.missingChunks.length > 0) {
        throw new Error(`لم تكتمل أجزاء الملف بعد (${active.missingChunks.length} جزء متبقٍ). أعد المحاولة لمتابعة الرفع`);
      }
      const done = await api.post<FileRow>(`/files/uploads/${encodeURIComponent(active.uploadId)}/complete`);
      setCompletedFile(done);
      setProgress(100);
      toast.success('تم رفع الملف. ستتم معالجة الفحص والصور المصغرة تلقائياً');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const abortAndClose = async () => {
    if (session && !completedFile) {
      try {
        await api.post(`/files/uploads/${encodeURIComponent(session.uploadId)}/abort`);
      } catch {
        // تُتجاهل أخطاء الإلغاء عند الإغلاق
      }
    }
    onClose();
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) void abortAndClose();
      }}
      title="رفع ملف جديد"
      size="lg"
      closeOnOverlay={false}
      footer={
        completedFile ? (
          <>
            <Button variant="secondary" onClick={onClose}>إغلاق</Button>
            <Button onClick={() => onUploaded(completedFile)}>عرض تفاصيل الملف</Button>
          </>
        ) : (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => void abortAndClose()}>
              {session ? 'إلغاء الرفع' : 'إلغاء'}
            </Button>
            <Button loading={busy} onClick={() => void startOrResume()}>
              {session ? 'متابعة الرفع' : 'بدء الرفع'}
            </Button>
          </>
        )
      }
    >
      {completedFile ? (
        <div className="page-stack">
          <div className="form-success">
            تم استلام الملف <strong>{completedFile.filename}</strong> ({formatSize(completedFile.sizeBytes)}) وحفظه مؤقتاً في الحجر الصحي.
            ستتم معالجة الفحص الأمني وتوليد الصور المصغرة تلقائياً في الخلفية، وسيتحول إلى «نشط» عند اكتمالها.
          </div>
          <div className="detail-grid">
            <KeyValue label="اسم الملف">{completedFile.filename}</KeyValue>
            <KeyValue label="الحالة"><StatusBadge status={completedFile.status} /></KeyValue>
            <KeyValue label="النوع"><span className="ltr">{completedFile.mimeType}</span></KeyValue>
            <KeyValue label="الحجم">{formatSize(completedFile.sizeBytes)}</KeyValue>
            <KeyValue label="التصنيف">{fileCategoryLabel(completedFile.category)}</KeyValue>
            <KeyValue label="SHA-256"><span className="ltr" style={{ fontSize: 11, wordBreak: 'break-all' }}>{completedFile.sha256}</span></KeyValue>
          </div>
        </div>
      ) : (
        <div className="page-stack">
          <div
            className="upload-dropzone"
            role="button"
            tabIndex={0}
            onClick={() => {
              if (!busy) inputRef.current?.click();
            }}
            onKeyDown={(event) => {
              if (!busy && (event.key === 'Enter' || event.key === ' ')) inputRef.current?.click();
            }}
          >
            <input
              ref={inputRef}
              type="file"
              style={{ display: 'none' }}
              onChange={(event) => {
                const picked = event.target.files?.[0] ?? null;
                setFile(picked);
                resetSession();
                event.target.value = '';
              }}
            />
            {file ? (
              <div>
                <div style={{ fontWeight: 700, color: 'var(--erp-text)' }}>{file.name}</div>
                <div style={{ fontSize: 12.5, marginTop: 4 }}>
                  {formatSize(file.size)} · {detectMime(file)}
                </div>
                <div style={{ fontSize: 12.5, marginTop: 6 }}>اضغط لاختيار ملف آخر</div>
              </div>
            ) : (
              <div>
                <div style={{ fontWeight: 700, color: 'var(--erp-text)' }}>اضغط لاختيار ملف من جهازك</div>
                <div style={{ fontSize: 12.5, marginTop: 4 }}>الحد الأقصى 500 ميجابايت · يُرفع على أجزاء قابلة للاستئناف</div>
              </div>
            )}
          </div>

          {session ? (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                <span>
                  تم رفع {formatSize(session.receivedBytes)} من {formatSize(session.sizeBytes)}
                  {session.missingChunks.length > 0 ? ` · ${formatNumber(session.missingChunks.length)} جزء متبقٍ` : ' · اكتملت جميع الأجزاء'}
                </span>
                <span className="num">{progress}%</span>
              </div>
              <div className="upload-progress">
                <div className="upload-progress__bar" style={{ width: `${progress}%` }} />
              </div>
            </div>
          ) : null}

          <div className="erp-grid-2">
            <Field label="تصنيف الملف" required>
              <Select value={category} onChange={(event) => setCategory(event.target.value)} disabled={busy || Boolean(session)} options={CATEGORY_OPTIONS} />
            </Field>
            <Field label="الفرع (اختياري)">
              <Select
                value={branchId}
                onChange={(event) => setBranchId(event.target.value)}
                placeholder="بدون فرع"
                disabled={busy || Boolean(session)}
                options={branchOptions}
              />
            </Field>
            <Field label="نوع الكيان المرتبط (اختياري)" hint="مثال: product أو customer">
              <Select
                value={ownerType}
                onChange={(event) => setOwnerType(event.target.value)}
                placeholder="بدون ارتباط"
                disabled={busy || Boolean(session)}
                options={ENTITY_TYPES.map((value) => ({ value, label: ENTITY_TYPE_LABELS[value] ?? value }))}
              />
            </Field>
            <Field label="معرّف الكيان المرتبط (اختياري)" hint="ObjectId مكوَّن من 24 خانة">
              <Input value={ownerId} onChange={(event) => setOwnerId(event.target.value)} disabled={busy || Boolean(session)} dir="ltr" />
            </Field>
          </div>
          <Field label="وصف الملف (اختياري)">
            <Textarea value={description} onChange={(event) => setDescription(event.target.value)} disabled={busy || Boolean(session)} />
          </Field>

          {error ? <div className="form-error">{error}</div> : null}
          <p className="erp-muted" style={{ fontSize: 12.5, margin: 0 }}>
            يُفحص نوع الملف من محتواه الفعلي (وليس الامتداد فقط)، ويُحفظ في مخزن GridFS مستقل، ويُحال إلى فحص البرمجيات الخبيثة إن كان محرك ClamAV مفعّلاً.
          </p>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// تفاصيل الملف
// ---------------------------------------------------------------------------

function FileDetailModal({
  fileId,
  onClose,
  onChanged,
}: {
  fileId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('files.write');
  const canDelete = hasPermission('files.delete');
  const branchOptions = useBranchOptions();

  const [editOpen, setEditOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('general');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [relationOpen, setRelationOpen] = useState(false);
  const [entityType, setEntityType] = useState('product');
  const [entityId, setEntityId] = useState('');
  const [relationType, setRelationType] = useState('attachment');
  const [relError, setRelError] = useState('');
  const [downloading, setDownloading] = useState(false);

  const query = useQuery({
    queryKey: ['file', fileId],
    queryFn: () => api.get<FileDetail>(`/files/${fileId}`),
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      return status === 'quarantined' || status === 'scanning' ? 3000 : false;
    },
  });

  const detail = query.data;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['file', fileId] });
    void queryClient.invalidateQueries({ queryKey: ['files'] });
    void queryClient.invalidateQueries({ queryKey: ['file-stats'] });
    onChanged();
  };

  const editMutation = useMutation({
    mutationFn: () =>
      api.patch(`/files/${fileId}`, {
        description: description.trim(),
        category,
      }),
    onSuccess: () => {
      toast.success('تم تحديث بيانات الملف');
      setEditOpen(false);
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.delete(`/files/${fileId}?reason=${encodeURIComponent(deleteReason.trim() || 'حذف بواسطة المستخدم')}`),
    onSuccess: () => {
      toast.success('تم نقل الملف إلى سلة المحذوفات وسيُحذف نهائياً بعد 7 أيام');
      setDeleteOpen(false);
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const restoreMutation = useMutation({
    mutationFn: () => api.post(`/files/${fileId}/restore`),
    onSuccess: () => {
      toast.success('تمت استعادة الملف');
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const purgeMutation = useMutation({
    mutationFn: () => api.post(`/files/${fileId}/purge-now`),
    onSuccess: () => {
      toast.success('تم حذف الملف نهائياً من المخزن');
      setPurgeOpen(false);
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const relationMutation = useMutation({
    mutationFn: () =>
      api.post(`/files/${fileId}/relations`, {
        entityType,
        entityId: entityId.trim(),
        relationType: relationType.trim() || 'attachment',
      }),
    onSuccess: () => {
      toast.success('تمت إضافة العلاقة');
      setEntityId('');
      setRelError('');
      refresh();
    },
    onError: (err) => setRelError(errorMessage(err)),
  });

  const removeRelationMutation = useMutation({
    mutationFn: (relationId: string) => api.delete(`/files/${fileId}/relations/${relationId}`),
    onSuccess: () => {
      toast.success('تم حذف العلاقة');
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const download = async () => {
    if (!detail) return;
    setDownloading(true);
    try {
      const { blob, filename } = await apiDownload(`/files/${fileId}/download?download=1`, detail.filename);
      saveBlob(blob, filename);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const branchName = detail?.branchId ? branchOptions.find((option) => option.value === detail.branchId)?.label ?? '—' : '—';
  const isImage = Boolean(detail && detail.mimeType.startsWith('image/'));
  const isDeleted = detail?.status === 'deleted';
  const isPurged = detail?.status === 'purged';
  const isProcessing = detail?.status === 'quarantined' || detail?.status === 'scanning';
  const isActive = detail?.status === 'active';
  const canUploadVersion = canWrite && detail && !isDeleted && !isPurged && detail.status !== 'infected';
  const canSoftDelete = canDelete && detail && !isDeleted && !isPurged;
  const canPurge = canDelete && isDeleted;

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={detail ? `تفاصيل الملف: ${detail.filename}` : 'تفاصيل الملف'}
        size="xl"
        footer={
          <>
            {isActive ? (
              <Button variant="secondary" loading={downloading} onClick={() => void download()}>
                تنزيل الملف
              </Button>
            ) : null}
            {canWrite && isDeleted ? (
              <Button loading={restoreMutation.isPending} onClick={() => restoreMutation.mutate()}>
                استعادة الملف
              </Button>
            ) : null}
            {canWrite && detail && !isDeleted && !isPurged ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setDescription(detail.description || '');
                  setCategory(detail.category);
                  setEditOpen(true);
                }}
              >
                تعديل البيانات
              </Button>
            ) : null}
            {canUploadVersion ? <Button variant="secondary" onClick={() => setVersionOpen(true)}>رفع إصدار جديد</Button> : null}
            {canSoftDelete ? (
              <Button
                variant="danger"
                onClick={() => {
                  setDeleteReason('');
                  setDeleteOpen(true);
                }}
              >
                حذف
              </Button>
            ) : null}
            {canPurge ? (
              <Button variant="danger" onClick={() => setPurgeOpen(true)}>
                حذف نهائي الآن
              </Button>
            ) : null}
            <Button variant="secondary" onClick={onClose}>إغلاق</Button>
          </>
        }
      >
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          {detail ? (
            <div className="page-stack">
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <StatusBadge status={detail.status} />
                <Badge tone="neutral">{fileCategoryLabel(detail.category)}</Badge>
                <Badge tone="info">الإصدار v{detail.version}</Badge>
                {detail.status === 'active' ? <Badge tone="success">متاح للتنزيل</Badge> : null}
                {detail.status === 'infected' ? <Badge tone="danger">معزول — مصاب</Badge> : null}
              </div>

              {isProcessing ? (
                <div className="form-success" style={{ background: 'var(--erp-warning-soft, #fff7e6)', color: 'var(--erp-warning-strong, #8a5a00)' }}>
                  الملف قيد المعالجة في الخلفية (فحص المحتوى وتوليد الصور المصغرة). ستتحدث هذه الصفحة تلقائياً.
                </div>
              ) : null}
              {detail.status === 'infected' ? (
                <div className="form-error">
                  اكتُشفت برمجية خبيثة في هذا الملف ({detail.scanEngine || 'محرك الفحص'})، وهو معزول ولا يمكن تنزيله أو معاينته.
                </div>
              ) : null}
              {detail.status === 'failed' ? (
                <div className="form-error">فشلت معالجة الملف. يمكنك حذفه أو إعادة رفعه كإصدار جديد.</div>
              ) : null}
              {isDeleted ? (
                <div className="form-error">
                  الملف محذوف (سلة المحذوفات) منذ {detail.deletedAt ? formatDateTime(detail.deletedAt) : '—'}
                  {detail.deleteReason ? ` · السبب: ${detail.deleteReason}` : ''}. يمكن استعادته قبل انتهاء مهلة 7 أيام.
                </div>
              ) : null}
              {isPurged ? (
                <div className="form-error">تم حذف هذا الملف نهائياً من المخزن ولا يمكن استعادته.</div>
              ) : null}

              <div className="detail-grid">
                <KeyValue label="اسم الملف">{detail.filename}</KeyValue>
                <KeyValue label="الحجم">{formatSize(detail.sizeBytes)}</KeyValue>
                <KeyValue label="النوع المعتمد"><span className="ltr">{detail.mimeType}</span></KeyValue>
                <KeyValue label="النوع المُعلن"><span className="ltr">{detail.declaredMimeType}</span></KeyValue>
                <KeyValue label="الامتداد"><span className="ltr">{detail.extension || '—'}</span></KeyValue>
                <KeyValue label="التصنيف">{fileCategoryLabel(detail.category)}</KeyValue>
                <KeyValue label="حالة الفحص">
                  {detail.scanStatus === 'clean'
                    ? 'سليم'
                    : detail.scanStatus === 'infected'
                      ? 'مصاب'
                      : detail.scanStatus === 'skipped'
                        ? 'تم التخطي (لا يوجد محرك فحص)'
                        : detail.scanStatus === 'error'
                          ? 'خطأ في الفحص'
                          : 'قيد الانتظار'}
                  {detail.scanEngine ? ` · ${detail.scanEngine}` : ''}
                </KeyValue>
                <KeyValue label="تاريخ الفحص">{detail.scannedAt ? formatDateTime(detail.scannedAt) : '—'}</KeyValue>
                <KeyValue label="الفرع">{branchName}</KeyValue>
                <KeyValue label="رفعه">{detail.uploadedByName || '—'}</KeyValue>
                <KeyValue label="تاريخ الرفع">{formatDateTime(detail.createdAt)}</KeyValue>
                <KeyValue label="آخر تحديث">{formatDateTime(detail.updatedAt)}</KeyValue>
                <KeyValue label="عدد التنزيلات">{formatNumber(detail.downloadCount)}</KeyValue>
                <KeyValue label="الكيان المرتبط">
                  {detail.ownerType ? `${ENTITY_TYPE_LABELS[detail.ownerType] ?? detail.ownerType}${detail.ownerId ? ` · ${detail.ownerId}` : ''}` : '—'}
                </KeyValue>
                <KeyValue label="الوصف">{detail.description || '—'}</KeyValue>
                <KeyValue label="SHA-256">
                  <span className="ltr" style={{ fontSize: 11, wordBreak: 'break-all' }}>{detail.sha256}</span>
                </KeyValue>
              </div>

              {isActive && isImage ? (
                <Card title="معاينة الملف">
                  <AuthImage path={`/files/${fileId}/download`} alt={detail.filename} maxHeight={320} />
                </Card>
              ) : null}

              {detail.thumbnails.length > 0 ? (
                <Card title="الصور المصغرة">
                  <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                    {detail.thumbnails.map((thumb) => (
                      <div key={thumb.size} style={{ minWidth: 120 }}>
                        <div className="erp-muted" style={{ fontSize: 12, marginBottom: 6 }}>
                          {THUMB_LABELS[thumb.size] ?? thumb.size}
                          {thumb.width && thumb.height ? ` · ${thumb.width}×${thumb.height}` : ''}
                          {thumb.bytes ? ` · ${formatSize(thumb.bytes)}` : ''}
                        </div>
                        <AuthImage path={`/files/${fileId}/thumbnail/${thumb.size}`} alt={`${detail.filename} - ${thumb.size}`} maxHeight={160} />
                      </div>
                    ))}
                  </div>
                </Card>
              ) : null}

              <Card title={`الإصدارات (${formatNumber(detail.versions.length)})`} padded={false}>
                <DataTable<FileVersionRow>
                  rows={detail.versions}
                  rowKey={(row) => row.id}
                  dense
                  empty={<div style={{ padding: 16, textAlign: 'center' }}>لا توجد إصدارات مسجلة</div>}
                  columns={[
                    {
                      key: 'version',
                      header: 'الإصدار',
                      render: (row) => (
                        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                          <span className="ltr" style={{ fontWeight: 700 }}>v{row.version}</span>
                          {row.isCurrent ? <Badge tone="success">الحالي</Badge> : null}
                        </span>
                      ),
                    },
                    { key: 'filename', header: 'اسم الملف', render: (row) => row.filename },
                    { key: 'mimeType', header: 'النوع', render: (row) => <span className="ltr">{row.mimeType}</span> },
                    { key: 'sizeBytes', header: 'الحجم', align: 'end', render: (row) => <span className="num">{formatSize(row.sizeBytes)}</span> },
                    { key: 'changeNote', header: 'ملاحظة التغيير', render: (row) => row.changeNote || '—' },
                    { key: 'uploadedByName', header: 'رفعه', render: (row) => row.uploadedByName || '—' },
                    { key: 'createdAt', header: 'التاريخ', render: (row) => formatDateTime(row.createdAt) },
                  ]}
                />
              </Card>

              <Card
                title={`العلاقات (${formatNumber(detail.relations.length)})`}
                padded={false}
                actions={
                  canWrite && !isDeleted && !isPurged ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setRelError('');
                        setRelationOpen((open) => !open);
                      }}
                    >
                      {relationOpen ? 'إخفاء النموذج' : 'إضافة علاقة'}
                    </Button>
                  ) : null
                }
              >
                {relationOpen ? (
                  <div style={{ padding: 14, borderBottom: '1px solid var(--erp-border)' }}>
                    <div className="erp-grid-3" style={{ alignItems: 'end' }}>
                      <Field label="نوع الكيان" required>
                        <Select
                          value={entityType}
                          onChange={(event) => setEntityType(event.target.value)}
                          options={ENTITY_TYPES.map((value) => ({ value, label: ENTITY_TYPE_LABELS[value] ?? value }))}
                        />
                      </Field>
                      <Field label="معرّف الكيان" required hint="ObjectId مكوَّن من 24 خانة">
                        <Input value={entityId} onChange={(event) => setEntityId(event.target.value)} dir="ltr" />
                      </Field>
                      <Field label="نوع العلاقة">
                        <Input value={relationType} onChange={(event) => setRelationType(event.target.value)} dir="ltr" />
                      </Field>
                    </div>
                    <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center' }}>
                      <Button
                        size="sm"
                        loading={relationMutation.isPending}
                        onClick={() => {
                          setRelError('');
                          if (!/^[a-f0-9]{24}$/i.test(entityId.trim())) {
                            setRelError('معرّف الكيان يجب أن يكون ObjectId صالحاً (24 خانة)');
                            return;
                          }
                          relationMutation.mutate();
                        }}
                      >
                        حفظ العلاقة
                      </Button>
                      {relError ? <span className="form-error" style={{ margin: 0 }}>{relError}</span> : null}
                    </div>
                  </div>
                ) : null}
                <DataTable<FileRelationRow>
                  rows={detail.relations}
                  rowKey={(row) => row.id}
                  dense
                  empty={<div style={{ padding: 16, textAlign: 'center' }}>لا توجد علاقات لهذا الملف</div>}
                  columns={[
                    { key: 'entityType', header: 'نوع الكيان', render: (row) => ENTITY_TYPE_LABELS[row.entityType] ?? row.entityType },
                    { key: 'entityId', header: 'معرّف الكيان', render: (row) => <span className="ltr" style={{ fontSize: 12 }}>{row.entityId}</span> },
                    { key: 'relationType', header: 'نوع العلاقة', render: (row) => <Badge tone="neutral">{row.relationType}</Badge> },
                    { key: 'createdByName', header: 'أضافها', render: (row) => row.createdByName || '—' },
                    { key: 'createdAt', header: 'التاريخ', render: (row) => (row.createdAt ? formatDateTime(row.createdAt) : '—') },
                    {
                      key: 'actions',
                      header: '',
                      render: (row) =>
                        canWrite ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={removeRelationMutation.isPending && removeRelationMutation.variables === row.id}
                            onClick={() => removeRelationMutation.mutate(row.id)}
                          >
                            إزالة
                          </Button>
                        ) : null,
                    },
                  ]}
                />
              </Card>
            </div>
          ) : null}
        </AsyncBlock>
      </Modal>

      {editOpen && detail ? (
        <Modal
          open
          onClose={() => setEditOpen(false)}
          title="تعديل بيانات الملف"
          size="md"
          footer={
            <>
              <Button variant="secondary" onClick={() => setEditOpen(false)}>إلغاء</Button>
              <Button loading={editMutation.isPending} onClick={() => editMutation.mutate()}>حفظ</Button>
            </>
          }
        >
          <div className="page-stack">
            <Field label="التصنيف" required>
              <Select value={category} onChange={(event) => setCategory(event.target.value)} options={CATEGORY_OPTIONS} />
            </Field>
            <Field label="الوصف">
              <Textarea value={description} onChange={(event) => setDescription(event.target.value)} />
            </Field>
          </div>
        </Modal>
      ) : null}

      {deleteOpen && detail ? (
        <Modal
          open
          onClose={() => setDeleteOpen(false)}
          title={`حذف الملف: ${detail.filename}`}
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setDeleteOpen(false)}>تراجع</Button>
              <Button variant="danger" loading={deleteMutation.isPending} onClick={() => deleteMutation.mutate()}>تأكيد الحذف</Button>
            </>
          }
        >
          <div className="page-stack">
            <p style={{ margin: 0 }}>
              سيُنقل الملف إلى سلة المحذوفات ويُمنع تنزيله فوراً، ثم يُحذف نهائياً من المخزن بعد 7 أيام. يمكن استعادته قبل انتهاء المهلة.
            </p>
            <Field label="سبب الحذف (اختياري)">
              <Textarea value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} placeholder="مثال: ملف مرفوع بالخطأ" />
            </Field>
          </div>
        </Modal>
      ) : null}

      {purgeOpen && detail ? (
        <Modal
          open
          onClose={() => setPurgeOpen(false)}
          title="حذف نهائي فوري"
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setPurgeOpen(false)}>تراجع</Button>
              <Button variant="danger" loading={purgeMutation.isPending} onClick={() => purgeMutation.mutate()}>حذف نهائي</Button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            سيُحذف محتوى الملف وجميع إصداراته وصوره المصغرة نهائياً من مخزن GridFS دون انتظار مهلة السبع أيام. لا يمكن التراجع عن هذا الإجراء.
          </p>
        </Modal>
      ) : null}

      {versionOpen && detail ? (
        <VersionUploadModal
          fileId={detail.id}
          currentFilename={detail.filename}
          onClose={() => setVersionOpen(false)}
          onUploaded={() => {
            setVersionOpen(false);
            refresh();
          }}
        />
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// رفع إصدار جديد
// ---------------------------------------------------------------------------

function VersionUploadModal({
  fileId,
  currentFilename,
  onClose,
  onUploaded,
}: {
  fileId: string;
  currentFilename: string;
  onClose: () => void;
  onUploaded: () => void;
}) {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [changeNote, setChangeNote] = useState('');
  const [session, setSession] = useState<UploadSession | null>(null);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const startOrResume = async () => {
    setError('');
    if (!file) {
      setError('اختر الملف الجديد للإصدار');
      return;
    }
    setBusy(true);
    try {
      let active: UploadSession;
      if (session) {
        active = await api.get<UploadSession>(`/files/uploads/${encodeURIComponent(session.uploadId)}`);
      } else {
        active = await api.post<UploadSession>(`/files/${fileId}/versions/init`, {
          filename: file.name,
          mimeType: detectMime(file),
          sizeBytes: file.size,
          changeNote: changeNote.trim() || undefined,
        });
      }
      setSession(active);
      setProgress(percentOf(active));
      active = await uploadMissingChunks(active, file, (next) => {
        setSession(next);
        setProgress(percentOf(next));
      });
      if (active.missingChunks.length > 0) {
        throw new Error(`لم تكتمل أجزاء الملف بعد (${active.missingChunks.length} جزء متبقٍ). أعد المحاولة لمتابعة الرفع`);
      }
      await api.post(`/files/uploads/${encodeURIComponent(active.uploadId)}/complete`);
      toast.success('تم رفع الإصدار الجديد. ستتم معالجته وفحصه قبل اعتماده');
      onUploaded();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!busy) onClose();
      }}
      title={`رفع إصدار جديد من: ${currentFilename}`}
      size="md"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>إلغاء</Button>
          <Button loading={busy} onClick={() => void startOrResume()}>
            {session ? 'متابعة الرفع' : 'بدء الرفع'}
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <div
          className="upload-dropzone"
          role="button"
          tabIndex={0}
          onClick={() => {
            if (!busy) inputRef.current?.click();
          }}
          onKeyDown={(event) => {
            if (!busy && (event.key === 'Enter' || event.key === ' ')) inputRef.current?.click();
          }}
        >
          <input
            ref={inputRef}
            type="file"
            style={{ display: 'none' }}
            onChange={(event) => {
              const picked = event.target.files?.[0] ?? null;
              setFile(picked);
              setSession(null);
              setProgress(0);
              setError('');
              event.target.value = '';
            }}
          />
          {file ? (
            <div>
              <div style={{ fontWeight: 700, color: 'var(--erp-text)' }}>{file.name}</div>
              <div style={{ fontSize: 12.5, marginTop: 4 }}>{formatSize(file.size)} · {detectMime(file)}</div>
            </div>
          ) : (
            <div style={{ fontWeight: 700, color: 'var(--erp-text)' }}>اضغط لاختيار الملف الجديد</div>
          )}
        </div>
        {session ? (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
              <span>تم رفع {formatSize(session.receivedBytes)} من {formatSize(session.sizeBytes)}</span>
              <span className="num">{progress}%</span>
            </div>
            <div className="upload-progress">
              <div className="upload-progress__bar" style={{ width: `${progress}%` }} />
            </div>
          </div>
        ) : null}
        <Field label="ملاحظة التغيير (اختيارية)">
          <Input value={changeNote} onChange={(event) => setChangeNote(event.target.value)} disabled={busy || Boolean(session)} placeholder="مثال: نسخة محدثة موقعة" />
        </Field>
        {error ? <div className="form-error">{error}</div> : null}
        <p className="erp-muted" style={{ fontSize: 12.5, margin: 0 }}>
          بعد اكتمال الرفع يدخل الإصدار الجديد دورة الفحص والمعالجة نفسها، ويظل الإصدار السابق محفوظاً في سجل الإصدارات.
        </p>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// النسخ الاحتياطي
// ---------------------------------------------------------------------------

function BackupsTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('files.write');
  const [createOpen, setCreateOpen] = useState(false);
  const [note, setNote] = useState('');

  const query = useQuery({
    queryKey: ['file-backups'],
    queryFn: () => api.get<BackupRow[]>('/files/backups'),
    refetchInterval: (q) => (q.state.data?.some((row) => row.status === 'running') ? 4000 : false),
  });

  const createMutation = useMutation({
    mutationFn: () => api.post<BackupRow>('/files/backups', { note: note.trim() || undefined }),
    onSuccess: (record) => {
      toast.success(`تم إنشاء النسخة الاحتياطية ${record.backupId}`);
      setCreateOpen(false);
      setNote('');
      void queryClient.invalidateQueries({ queryKey: ['file-backups'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <span className="erp-muted" style={{ fontSize: 13 }}>
            تُنشئ النسخة الاحتياطية ملف بيان (manifest) لكل الملفات النشطة والمعزولة مع بصمات SHA-256، ويُخزَّن تحت مجلد النسخ الاحتياطي على الخادم.
          </span>
          <div className="toolbar__spacer" />
          <Button variant="secondary" onClick={() => void query.refetch()}>تحديث</Button>
          {canWrite ? (
            <Button
              onClick={() => {
                setNote('');
                setCreateOpen(true);
              }}
            >
              إنشاء نسخة احتياطية
            </Button>
          ) : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<BackupRow>
            rows={query.data ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لم تُنشأ أي نسخة احتياطية للملفات بعد</div>}
            columns={[
              { key: 'backupId', header: 'معرّف النسخة', render: (row) => <span className="ltr" style={{ fontWeight: 700, fontSize: 12 }}>{row.backupId}</span> },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
              { key: 'fileCount', header: 'عدد الملفات', align: 'end', render: (row) => <span className="num">{formatNumber(row.fileCount)}</span> },
              { key: 'totalBytes', header: 'الحجم', align: 'end', render: (row) => <span className="num">{formatSize(row.totalBytes)}</span> },
              { key: 'startedAt', header: 'بدأت', render: (row) => formatDateTime(row.startedAt) },
              { key: 'completedAt', header: 'اكتملت', render: (row) => (row.completedAt ? formatDateTime(row.completedAt) : '—') },
              { key: 'createdByName', header: 'أنشأها', render: (row) => row.createdByName || '—' },
              {
                key: 'manifest',
                header: 'البيان',
                render: (row) =>
                  row.error ? (
                    <span style={{ color: 'var(--erp-danger)', fontSize: 12 }}>{row.error}</span>
                  ) : row.manifestPath ? (
                    <div>
                      <div className="ltr" style={{ fontSize: 11, wordBreak: 'break-all' }}>{row.manifestPath}</div>
                      {row.manifestSha256 ? (
                        <div className="erp-muted ltr" style={{ fontSize: 10.5 }}>SHA-256: {row.manifestSha256.slice(0, 16)}…</div>
                      ) : null}
                    </div>
                  ) : (
                    '—'
                  ),
              },
            ]}
          />
        </AsyncBlock>
      </Card>

      {createOpen ? (
        <Modal
          open
          onClose={() => setCreateOpen(false)}
          title="إنشاء نسخة احتياطية للملفات"
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setCreateOpen(false)}>إلغاء</Button>
              <Button loading={createMutation.isPending} onClick={() => createMutation.mutate()}>إنشاء النسخة</Button>
            </>
          }
        >
          <div className="page-stack">
            <p style={{ margin: 0 }}>سيتم توليد ملف بيان يحتوي على بيانات كل الملفات وبصماتها وتخزينه في مجلد النسخ الاحتياطي المخصص.</p>
            <Field label="ملاحظة (اختيارية)">
              <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="مثال: نسخة نهاية الشهر" />
            </Field>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
