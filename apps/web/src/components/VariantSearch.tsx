import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Input, Spinner } from '@erp/ui';
import { api } from '../api/client';
import { statusTone } from '../lib/format';
import { useDebounced } from '../lib/hooks';

export interface VariantHit {
  id: string;
  variantId: string;
  productId: string;
  productName: string;
  sku: string;
  barcode: string;
  colorName: string;
  sizeName: string;
  retailPriceMinor: number;
  taxRateBp: number;
  productStatus: string;
}

export function variantLabel(variant: { productName: string; colorName?: string; sizeName?: string; sku?: string }): string {
  const parts = [variant.productName];
  const variantPart = [variant.colorName, variant.sizeName].filter(Boolean).join(' / ');
  if (variantPart) parts.push(variantPart);
  return `${parts.join(' — ')}${variant.sku ? ` (${variant.sku})` : ''}`;
}

/** حقل بحث واختيار صنف (متغير منتج) من الكتالوج المركزي */
export function VariantSearch({
  onPick,
  placeholder = 'ابحث باسم المنتج أو الكود أو الباركود…',
  autoFocus = false,
}: {
  onPick: (variant: VariantHit) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [term, setTerm] = useState('');
  const debounced = useDebounced(term.trim(), 250);
  const query = useQuery({
    queryKey: ['variant-search', debounced],
    queryFn: () => api.get<VariantHit[]>('/catalog/products/variants/search', { q: debounced }),
    enabled: debounced.length > 0,
    staleTime: 30_000,
  });
  const hits = query.data ?? [];

  return (
    <div style={{ position: 'relative' }}>
      <Input
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        aria-label={placeholder}
      />
      {debounced.length > 0 ? (
        <div
          style={{
            position: 'absolute',
            insetInline: 0,
            top: '100%',
            zIndex: 40,
            marginTop: 4,
            background: 'var(--erp-surface)',
            border: '1px solid var(--erp-border-strong)',
            borderRadius: 10,
            boxShadow: 'var(--erp-shadow)',
            maxHeight: 300,
            overflowY: 'auto',
            padding: 6,
          }}
        >
          {query.isFetching ? (
            <div style={{ padding: 10, textAlign: 'center' }}>
              <Spinner size="sm" />
            </div>
          ) : hits.length === 0 ? (
            <div className="erp-muted" style={{ padding: 10, fontSize: 12.5 }}>
              لا توجد منتجات مطابقة
            </div>
          ) : (
            hits.map((hit) => (
              <button
                key={hit.id}
                type="button"
                className="pick-card"
                style={{ display: 'block', width: '100%', marginBottom: 4, padding: '8px 10px' }}
                onClick={() => {
                  onPick(hit);
                  setTerm('');
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ fontWeight: 700, fontSize: 13 }}>{variantLabel(hit)}</span>
                  <span className={`erp-badge erp-badge--${statusTone(hit.productStatus)}`}>
                    {hit.productStatus === 'active' ? 'نشط' : hit.productStatus === 'inactive' ? 'غير نشط' : 'متوقف'}
                  </span>
                </div>
                <div className="pick-card__meta" style={{ marginTop: 2 }}>
                  كود: <span className="ltr">{hit.sku}</span>
                  {hit.barcode ? <> · باركود: <span className="ltr">{hit.barcode}</span></> : null}
                </div>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
