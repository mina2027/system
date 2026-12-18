import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  Button,
  Card,
  DataTable,
  Field,
  Input,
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
import { formatMoney, fromMinor, toMinor } from '../lib/format';
import { useAuth } from '../store/auth';

interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

interface Lookup {
  id: string;
  code: string;
  name: string;
  parentId: string;
  sortOrder: number;
  isActive: boolean;
}

interface Variant {
  id: string;
  productId: string;
  sku: string;
  barcode: string;
  colorName: string;
  sizeName: string;
  retailPriceMinor: number;
  costPriceMinor?: number;
  isActive: boolean;
}

interface ProductRow {
  id: string;
  code: string;
  name: string;
  description: string;
  categoryId: string;
  categoryName: string;
  brandId: string;
  brandName: string;
  seasonId: string;
  seasonName: string;
  collectionId: string;
  collectionName: string;
  style: string;
  model: string;
  status: string;
  taxRateBp: number | null;
  variants: Variant[];
  createdAt: string;
  updatedAt: string;
}

export function ProductsPage() {
  const [tab, setTab] = useState('products');
  return (
    <div className="page-stack">
      <PageHeader title="المنتجات والكتالوج" subtitle="إدارة المنتجات ومتغيراتها (اللون/المقاس) والأكواد والباركود والتصنيفات والعلامات" />
      <Tabs
        items={[
          { key: 'products', label: 'المنتجات' },
          { key: 'categories', label: 'التصنيفات' },
          { key: 'brands', label: 'العلامات التجارية' },
          { key: 'seasons', label: 'المواسم' },
          { key: 'collections', label: 'المجموعات' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'products' ? <ProductsTab /> : null}
      {tab === 'categories' ? <LookupTab kind="categories" title="التصنيفات" withParent /> : null}
      {tab === 'brands' ? <LookupTab kind="brands" title="العلامات التجارية" /> : null}
      {tab === 'seasons' ? <LookupTab kind="seasons" title="المواسم" /> : null}
      {tab === 'collections' ? <LookupTab kind="collections" title="المجموعات" /> : null}
    </div>
  );
}

function ProductsTab() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('catalog.write');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search.trim(), 350);
  const [status, setStatus] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [editing, setEditing] = useState<ProductRow | 'new' | null>(null);
  const [deactivating, setDeactivating] = useState<ProductRow | null>(null);

  const categoriesQuery = useQuery({
    queryKey: ['catalog-categories'],
    queryFn: () => api.get<Lookup[]>('/catalog/categories'),
  });

  const query = useQuery({
    queryKey: ['products', page, debouncedSearch, status, categoryId],
    queryFn: () =>
      api.get<Paginated<ProductRow>>('/catalog/products', {
        page,
        pageSize: 15,
        search: debouncedSearch || undefined,
        status: status || undefined,
        categoryId: categoryId || undefined,
      }),
  });

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['products'] });

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <SearchField value={search} onChange={(value) => { setSearch(value); setPage(1); }} placeholder="بحث بالاسم أو الكود أو SKU أو الباركود…" />
          <Select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            placeholder="كل الحالات"
            options={[
              { value: 'active', label: 'نشط' },
              { value: 'inactive', label: 'غير نشط' },
              { value: 'discontinued', label: 'متوقف' },
            ]}
          />
          <Select
            value={categoryId}
            onChange={(event) => { setCategoryId(event.target.value); setPage(1); }}
            placeholder="كل التصنيفات"
            options={(categoriesQuery.data ?? []).map((item) => ({ value: item.id, label: item.name }))}
          />
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setEditing('new')}>منتج جديد</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<ProductRow>
            rows={query.data?.items ?? []}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد منتجات مطابقة</div>}
            columns={[
              {
                key: 'name',
                header: 'المنتج',
                render: (row) => (
                  <div>
                    <div style={{ fontWeight: 700 }}>{row.name}</div>
                    <div className="erp-muted ltr" style={{ fontSize: 12 }}>{row.code}</div>
                  </div>
                ),
              },
              { key: 'categoryName', header: 'التصنيف', render: (row) => row.categoryName || '—' },
              { key: 'brandName', header: 'العلامة', render: (row) => row.brandName || '—' },
              {
                key: 'variants',
                header: 'المتغيرات',
                render: (row) => (
                  <div className="tag-list">
                    {row.variants.slice(0, 4).map((variant) => (
                      <Badge key={variant.id} tone={variant.isActive ? 'neutral' : 'danger'}>
                        {[variant.colorName, variant.sizeName].filter(Boolean).join(' / ') || variant.sku}
                      </Badge>
                    ))}
                    {row.variants.length > 4 ? <Badge tone="info">+{row.variants.length - 4}</Badge> : null}
                  </div>
                ),
              },
              {
                key: 'prices',
                header: 'نطاق السعر',
                align: 'end',
                render: (row) => {
                  const prices = row.variants.map((variant) => variant.retailPriceMinor);
                  if (prices.length === 0) return '—';
                  const min = Math.min(...prices);
                  const max = Math.max(...prices);
                  return (
                    <span className="num">
                      {min === max ? formatMoney(min) : `${formatMoney(min)} — ${formatMoney(max)}`}
                    </span>
                  );
                },
              },
              { key: 'status', header: 'الحالة', render: (row) => <StatusBadge status={row.status} /> },
              {
                key: 'actions',
                header: 'إجراءات',
                render: (row) =>
                  canWrite ? (
                    <div className="inline-actions">
                      <Button size="sm" variant="secondary" onClick={() => setEditing(row)}>تعديل</Button>
                      {row.status !== 'inactive' ? (
                        <Button size="sm" variant="ghost" onClick={() => setDeactivating(row)}>تعطيل</Button>
                      ) : null}
                    </div>
                  ) : null,
              },
            ]}
          />
          <Pagination page={page} pageSize={15} total={query.data?.total ?? 0} onChange={setPage} />
        </AsyncBlock>
      </Card>

      {editing ? (
        <ProductFormModal
          productId={editing === 'new' ? null : editing.id}
          categories={categoriesQuery.data ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            invalidate();
            toast.success('تم حفظ المنتج');
          }}
        />
      ) : null}

      {deactivating ? (
        <Modal
          open
          onClose={() => setDeactivating(null)}
          title="تعطيل المنتج"
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setDeactivating(null)}>تراجع</Button>
              <Button
                variant="danger"
                onClick={() => {
                  void api
                    .delete(`/catalog/products/${deactivating.id}`)
                    .then(() => {
                      toast.success('تم تعطيل المنتج ومتغيراته');
                      setDeactivating(null);
                      invalidate();
                    })
                    .catch((err) => toast.error(errorMessage(err)));
                }}
              >
                تأكيد التعطيل
              </Button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            سيتم تعطيل المنتج «{deactivating.name}» وجميع متغيراته، ولن يظهر في البحث داخل نقاط البيع. يمكنك إعادة تنشيطه لاحقاً من شاشة التعديل.
          </p>
        </Modal>
      ) : null}
    </div>
  );
}

interface DraftVariant {
  key: string;
  id?: string;
  sku: string;
  barcode: string;
  colorName: string;
  sizeName: string;
  retail: string;
  cost: string;
  isActive: boolean;
}

function emptyVariant(): DraftVariant {
  return { key: `v-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, sku: '', barcode: '', colorName: '', sizeName: '', retail: '', cost: '0', isActive: true };
}

function ProductFormModal({
  productId,
  categories,
  onClose,
  onSaved,
}: {
  productId: string | null;
  categories: Lookup[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const queryClient = useQueryClient();
  const [loaded, setLoaded] = useState(productId === null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [seasonId, setSeasonId] = useState('');
  const [collectionId, setCollectionId] = useState('');
  const [style, setStyle] = useState('');
  const [model, setModel] = useState('');
  const [status, setStatus] = useState('active');
  const [taxRate, setTaxRate] = useState('');
  const [variants, setVariants] = useState<DraftVariant[]>([emptyVariant()]);
  const [error, setError] = useState('');

  const brandsQuery = useQuery({ queryKey: ['catalog-brands'], queryFn: () => api.get<Lookup[]>('/catalog/brands') });
  const seasonsQuery = useQuery({ queryKey: ['catalog-seasons'], queryFn: () => api.get<Lookup[]>('/catalog/seasons') });
  const collectionsQuery = useQuery({ queryKey: ['catalog-collections'], queryFn: () => api.get<Lookup[]>('/catalog/collections') });

  const detailQuery = useQuery({
    queryKey: ['product-detail', productId],
    queryFn: () => api.get<ProductRow>(`/catalog/products/${productId}`),
    enabled: productId !== null,
  });

  useEffect(() => {
    const data = detailQuery.data;
    if (!data || loaded) return;
    setName(data.name);
    setCode(data.code);
    setDescription(data.description);
    setCategoryId(data.categoryId);
    setBrandId(data.brandId);
    setSeasonId(data.seasonId);
    setCollectionId(data.collectionId);
    setStyle(data.style);
    setModel(data.model);
    setStatus(data.status);
    setTaxRate(data.taxRateBp === null || data.taxRateBp === undefined ? '' : String(data.taxRateBp));
    setVariants(
      data.variants.map((variant) => ({
        key: variant.id,
        id: variant.id,
        sku: variant.sku,
        barcode: variant.barcode ?? '',
        colorName: variant.colorName ?? '',
        sizeName: variant.sizeName ?? '',
        retail: fromMinor(variant.retailPriceMinor),
        cost: fromMinor(variant.costPriceMinor ?? 0),
        isActive: variant.isActive,
      })),
    );
    setLoaded(true);
  }, [detailQuery.data, loaded]);

  const mutation = useMutation({
    mutationFn: () => {
      const payload = {
        name: name.trim(),
        code: code.trim() || undefined,
        description: description.trim() || undefined,
        categoryId: categoryId || undefined,
        brandId: brandId || undefined,
        seasonId: seasonId || undefined,
        collectionId: collectionId || undefined,
        style: style.trim() || undefined,
        model: model.trim() || undefined,
        status,
        ...(taxRate.trim() !== '' ? { taxRateBp: Math.round(Number(taxRate)) } : {}),
        variants: variants.map((variant) => ({
          ...(variant.id ? { id: variant.id } : {}),
          sku: variant.sku.trim() || undefined,
          barcode: variant.barcode.trim() || undefined,
          colorName: variant.colorName.trim() || undefined,
          sizeName: variant.sizeName.trim() || undefined,
          retailPriceMinor: toMinor(variant.retail),
          costPriceMinor: toMinor(variant.cost),
          isActive: variant.isActive,
        })),
      };
      return productId ? api.patch(`/catalog/products/${productId}`, payload) : api.post('/catalog/products', payload);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['product-detail', productId] });
      onSaved();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const updateVariant = (key: string, patch: Partial<DraftVariant>) => {
    setVariants((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  };

  const submit = () => {
    setError('');
    if (name.trim().length < 2) { setError('اسم المنتج مطلوب'); return; }
    if (variants.length === 0) { setError('أضف متغيراً واحداً على الأقل'); return; }
    for (const variant of variants) {
      if (toMinor(variant.retail) <= 0) { setError('سعر البيع مطلوب لكل متغير ويجب أن يكون أكبر من صفر'); return; }
      if (toMinor(variant.cost) < 0) { setError('تكلفة الشراء لا يمكن أن تكون سالبة'); return; }
    }
    if (taxRate.trim() !== '') {
      const bp = Number(taxRate);
      if (!Number.isInteger(bp) || bp < 0 || bp > 10000) { setError('نسبة الضريبة يجب أن تكون بين 0 و 10000 نقطة أساس (مثال: 1400 = 14%)'); return; }
    }
    mutation.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={productId ? 'تعديل المنتج' : 'منتج جديد'}
      size="xl"
      closeOnOverlay={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button loading={mutation.isPending} disabled={!loaded} onClick={submit}>حفظ المنتج</Button>
        </>
      }
    >
      <AsyncBlock isLoading={!loaded} error={detailQuery.error} onRetry={() => void detailQuery.refetch()} compact>
        <div className="page-stack">
          <div className="erp-grid-3">
            <Field label="اسم المنتج" required><Input value={name} onChange={(event) => setName(event.target.value)} /></Field>
            <Field label="كود المنتج (اختياري)"><Input value={code} onChange={(event) => setCode(event.target.value)} dir="ltr" /></Field>
            <Field label="الحالة">
              <Select
                value={status}
                onChange={(event) => setStatus(event.target.value)}
                options={[
                  { value: 'active', label: 'نشط' },
                  { value: 'inactive', label: 'غير نشط' },
                  { value: 'discontinued', label: 'متوقف' },
                ]}
              />
            </Field>
            <Field label="التصنيف">
              <Select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} placeholder="بدون تصنيف" options={categories.map((item) => ({ value: item.id, label: item.name }))} />
            </Field>
            <Field label="العلامة التجارية">
              <Select value={brandId} onChange={(event) => setBrandId(event.target.value)} placeholder="بدون علامة" options={(brandsQuery.data ?? []).map((item) => ({ value: item.id, label: item.name }))} />
            </Field>
            <Field label="الموسم">
              <Select value={seasonId} onChange={(event) => setSeasonId(event.target.value)} placeholder="بدون موسم" options={(seasonsQuery.data ?? []).map((item) => ({ value: item.id, label: item.name }))} />
            </Field>
            <Field label="المجموعة">
              <Select value={collectionId} onChange={(event) => setCollectionId(event.target.value)} placeholder="بدون مجموعة" options={(collectionsQuery.data ?? []).map((item) => ({ value: item.id, label: item.name }))} />
            </Field>
            <Field label="الطراز (Style)"><Input value={style} onChange={(event) => setStyle(event.target.value)} /></Field>
            <Field label="الموديل"><Input value={model} onChange={(event) => setModel(event.target.value)} /></Field>
            <Field label="نسبة الضريبة (نقطة أساس)" hint="اتركه فارغاً لاستخدام نسبة المنشأة الافتراضية (1400 = 14%)">
              <Input type="number" min={0} max={10000} step={1} value={taxRate} onChange={(event) => setTaxRate(event.target.value)} placeholder="افتراضي" />
            </Field>
          </div>
          <Field label="الوصف"><Textarea value={description} onChange={(event) => setDescription(event.target.value)} /></Field>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span className="erp-field__label" style={{ margin: 0 }}>متغيرات المنتج (لون / مقاس / سعر)</span>
              <Button size="sm" variant="secondary" onClick={() => setVariants((current) => [...current, emptyVariant()])}>إضافة متغير</Button>
            </div>
            <div className="erp-table-wrap">
              <table className="erp-table erp-table--dense">
                <thead>
                  <tr>
                    <th>اللون</th>
                    <th>المقاس</th>
                    <th>SKU (اختياري)</th>
                    <th>الباركود</th>
                    <th style={{ width: 120 }}>سعر البيع (ج.م)</th>
                    <th style={{ width: 120 }}>التكلفة (ج.م)</th>
                    <th style={{ width: 70 }}>نشط</th>
                    <th style={{ width: 46 }} />
                  </tr>
                </thead>
                <tbody>
                  {variants.map((variant) => (
                    <tr key={variant.key}>
                      <td><Input value={variant.colorName} onChange={(event) => updateVariant(variant.key, { colorName: event.target.value })} /></td>
                      <td><Input value={variant.sizeName} onChange={(event) => updateVariant(variant.key, { sizeName: event.target.value })} /></td>
                      <td><Input value={variant.sku} onChange={(event) => updateVariant(variant.key, { sku: event.target.value })} dir="ltr" /></td>
                      <td><Input value={variant.barcode} onChange={(event) => updateVariant(variant.key, { barcode: event.target.value })} dir="ltr" /></td>
                      <td>
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={variant.retail}
                          onChange={(event) => updateVariant(variant.key, { retail: event.target.value })}
                        />
                      </td>
                      <td>
                        <Input
                          type="number"
                          min={0}
                          step="0.01"
                          value={variant.cost}
                          onChange={(event) => updateVariant(variant.key, { cost: event.target.value })}
                        />
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          checked={variant.isActive}
                          onChange={(event) => updateVariant(variant.key, { isActive: event.target.checked })}
                          aria-label="متغير نشط"
                        />
                      </td>
                      <td>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={variants.length <= 1}
                          onClick={() => setVariants((current) => current.filter((item) => item.key !== variant.key))}
                        >
                          ×
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="erp-muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
              يُولَّد SKU تلقائياً عند تركه فارغاً. لا يمكن حذف متغير موجود من هنا؛ عطّله بدلاً من ذلك للحفاظ على حركة المخزون والفواتير.
            </p>
          </div>
          {error ? <div className="form-error">{error}</div> : null}
        </div>
      </AsyncBlock>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// القوائم البسيطة (التصنيفات، العلامات، المواسم، المجموعات)
// ---------------------------------------------------------------------------

function LookupTab({
  kind,
  title,
  withParent = false,
}: {
  kind: 'categories' | 'brands' | 'seasons' | 'collections';
  title: string;
  withParent?: boolean;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasPermission = useAuth((state) => state.hasPermission);
  const canWrite = hasPermission('catalog.write');
  const [editing, setEditing] = useState<Lookup | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Lookup | null>(null);

  const query = useQuery({
    queryKey: [`catalog-${kind}`],
    queryFn: () => api.get<Lookup[]>(`/catalog/${kind}`),
  });
  const rows = query.data ?? [];
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: [`catalog-${kind}`] });
    void queryClient.invalidateQueries({ queryKey: ['products'] });
  };
  const nameOf = (id: string) => rows.find((item) => item.id === id)?.name ?? '';

  return (
    <div className="page-stack">
      <Card>
        <div className="toolbar">
          <span className="erp-muted" style={{ fontSize: 13 }}>عدد العناصر: {rows.length}</span>
          <div className="toolbar__spacer" />
          {canWrite ? <Button onClick={() => setEditing('new')}>إضافة {title.replace(/^ال/, '')}</Button> : null}
        </div>
      </Card>
      <Card padded={false}>
        <AsyncBlock isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()}>
          <DataTable<Lookup>
            rows={rows}
            rowKey={(row) => row.id}
            empty={<div style={{ padding: 20, textAlign: 'center' }}>لا توجد عناصر</div>}
            columns={[
              { key: 'code', header: 'الكود', render: (row) => <span className="ltr">{row.code || '—'}</span> },
              { key: 'name', header: 'الاسم', render: (row) => <span style={{ fontWeight: 700 }}>{row.name}</span> },
              ...(withParent
                ? [{ key: 'parentId', header: 'التصنيف الأب', render: (row: Lookup) => (row.parentId ? nameOf(row.parentId) || '—' : '—') }]
                : []),
              ...(withParent ? [{ key: 'sortOrder', header: 'الترتيب', align: 'end' as const, render: (row: Lookup) => <span className="num">{row.sortOrder}</span> }] : []),
              { key: 'isActive', header: 'الحالة', render: (row) => <ActiveBadge active={row.isActive} /> },
              {
                key: 'actions',
                header: 'إجراءات',
                render: (row) =>
                  canWrite ? (
                    <div className="inline-actions">
                      <Button size="sm" variant="secondary" onClick={() => setEditing(row)}>تعديل</Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeleting(row)}>حذف</Button>
                    </div>
                  ) : null,
              },
            ]}
          />
        </AsyncBlock>
      </Card>

      {editing ? (
        <LookupFormModal
          kind={kind}
          title={title}
          item={editing === 'new' ? null : editing}
          allItems={rows}
          withParent={withParent}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            invalidate();
            toast.success('تم الحفظ');
          }}
        />
      ) : null}

      {deleting ? (
        <Modal
          open
          onClose={() => setDeleting(null)}
          title={`حذف: ${deleting.name}`}
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setDeleting(null)}>تراجع</Button>
              <Button
                variant="danger"
                onClick={() => {
                  void api
                    .delete(`/catalog/${kind}/${deleting.id}`)
                    .then(() => {
                      toast.success('تم الحذف');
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
          <p style={{ margin: 0 }}>لا يمكن حذف العنصر إذا كان مرتبطاً بمنتجات أو عناصر فرعية.</p>
        </Modal>
      ) : null}
    </div>
  );
}

function LookupFormModal({
  kind,
  title,
  item,
  allItems,
  withParent,
  onClose,
  onSaved,
}: {
  kind: 'categories' | 'brands' | 'seasons' | 'collections';
  title: string;
  item: Lookup | null;
  allItems: Lookup[];
  withParent: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [code, setCode] = useState(item?.code ?? '');
  const [parentId, setParentId] = useState(item?.parentId ?? '');
  const [sortOrder, setSortOrder] = useState(String(item?.sortOrder ?? 0));
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: () => {
      const payload: Record<string, unknown> = { name: name.trim(), code: code.trim() || undefined };
      if (withParent) {
        payload.parentId = parentId || undefined;
        payload.sortOrder = Number(sortOrder) || 0;
      }
      return item ? api.patch(`/catalog/${kind}/${item.id}`, payload) : api.post(`/catalog/${kind}`, payload);
    },
    onSuccess: onSaved,
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={item ? `تعديل ${title}: ${item.name}` : `إضافة إلى ${title}`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>إلغاء</Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setError('');
              if (name.trim().length < (withParent ? 2 : 1)) { setError('الاسم مطلوب'); return; }
              mutation.mutate();
            }}
          >
            حفظ
          </Button>
        </>
      }
    >
      <div className="page-stack">
        <Field label="الاسم" required><Input value={name} onChange={(event) => setName(event.target.value)} /></Field>
        <Field label="الكود (اختياري)"><Input value={code} onChange={(event) => setCode(event.target.value)} dir="ltr" /></Field>
        {withParent ? (
          <>
            <Field label="التصنيف الأب (اختياري)">
              <Select
                value={parentId}
                onChange={(event) => setParentId(event.target.value)}
                placeholder="بدون أب (تصنيف رئيسي)"
                options={allItems.filter((option) => option.id !== item?.id).map((option) => ({ value: option.id, label: option.name }))}
              />
            </Field>
            <Field label="ترتيب العرض">
              <Input type="number" min={0} value={sortOrder} onChange={(event) => setSortOrder(event.target.value)} />
            </Field>
          </>
        ) : null}
        {error ? <div className="form-error">{error}</div> : null}
      </div>
    </Modal>
  );
}
