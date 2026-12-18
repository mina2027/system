import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, EmptyState, Input, Spinner, useToast } from '@erp/ui';
import type {
  CatalogVariantView,
  CheckoutResult,
  CustomerView,
  PaymentInput,
  PosConfig,
  Receipt,
} from '../../../shared/types';
import { call, errorCode, errorMessage } from '../lib/pos';
import { money, parseMoneyInput } from '../lib/format';
import { computeCartTotals, maxLineDiscountMinor } from '../lib/invoice-math';
import { CustomerDialog } from '../components/CustomerDialog';
import { PaymentDialog } from '../components/PaymentDialog';
import { ReceiptModal } from '../components/ReceiptModal';

interface CartItem {
  variantId: string;
  sku: string;
  productName: string;
  colorName: string | null;
  sizeName: string | null;
  unitPriceMinor: number;
  taxRateBp: number;
  availableQty: number;
  qty: number;
  discountInput: string;
}

function variantSubtitle(variant: Pick<CatalogVariantView, 'colorName' | 'sizeName' | 'sku'>): string {
  return [variant.colorName, variant.sizeName].filter(Boolean).join(' / ');
}

export function CheckoutScreen({
  config,
  dataVersion,
  active = true,
}: {
  config: PosConfig;
  dataVersion: number;
  active?: boolean;
}) {
  const toast = useToast();
  const digits = config.currencyFractionDigits;
  const barcodeRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [onlyAvailable, setOnlyAvailable] = useState(true);
  const [results, setResults] = useState<CatalogVariantView[]>([]);
  const [loadingResults, setLoadingResults] = useState(false);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [barcodeBusy, setBarcodeBusy] = useState(false);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [customer, setCustomer] = useState<CustomerView | null>(null);
  const [customerOpen, setCustomerOpen] = useState(false);

  const [paymentOpen, setPaymentOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  const [lastSale, setLastSale] = useState<{ saleId: string; receipt: Receipt; localInvoiceNo: string } | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);

  const requestSeq = useRef(0);

  const loadCatalog = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoadingResults(true);
    try {
      const rows = await call<CatalogVariantView[]>('catalog.search', {
        query,
        onlyAvailable,
        limit: 80,
      });
      if (seq === requestSeq.current) setResults(rows);
    } catch (error) {
      if (seq === requestSeq.current) toast.error(errorMessage(error));
    } finally {
      if (seq === requestSeq.current) setLoadingResults(false);
    }
  }, [query, onlyAvailable, toast]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadCatalog(), 180);
    return () => window.clearTimeout(timer);
  }, [loadCatalog, dataVersion]);

  const addToCart = useCallback(
    (variant: CatalogVariantView) => {
      if (variant.availableQty <= 0) {
        toast.error(`الصنف ${variant.productName} (${variant.sku}) غير متاح للبيع على هذا الجهاز`);
        return;
      }
      if (variant.status !== 'active') {
        toast.error('هذا الصنف غير نشط ولا يمكن بيعه');
        return;
      }
      setCart((prev) => {
        const existing = prev.find((item) => item.variantId === variant.variantId);
        if (existing) {
          if (existing.qty + 1 > Math.max(variant.availableQty, existing.availableQty)) {
            toast.error(`الكمية المتاحة من ${variant.productName} (${variant.sku}) ${variant.availableQty} فقط`);
            return prev;
          }
          return prev.map((item) =>
            item.variantId === variant.variantId
              ? {
                  ...item,
                  qty: item.qty + 1,
                  availableQty: Math.max(item.availableQty, variant.availableQty),
                }
              : item,
          );
        }
        return [
          ...prev,
          {
            variantId: variant.variantId,
            sku: variant.sku,
            productName: variant.productName,
            colorName: variant.colorName,
            sizeName: variant.sizeName,
            unitPriceMinor: variant.retailPriceMinor,
            taxRateBp: variant.taxRateBp,
            availableQty: variant.availableQty,
            qty: 1,
            discountInput: '',
          },
        ];
      });
    },
    [toast],
  );

  const handleBarcode = useCallback(async () => {
    const code = barcodeInput.trim();
    if (!code || barcodeBusy) return;
    setBarcodeBusy(true);
    try {
      const variant = await call<CatalogVariantView | null>('catalog.byBarcode', { barcode: code });
      if (!variant) {
        toast.error(`لا يوجد صنف بالباركود ${code}`);
      } else if (variant.status !== 'active') {
        toast.error('الصنف غير نشط ولا يمكن بيعه');
      } else {
        addToCart(variant);
        setBarcodeInput('');
      }
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBarcodeBusy(false);
      barcodeRef.current?.focus();
    }
  }, [addToCart, barcodeBusy, barcodeInput, toast]);

  const changeQty = (variantId: string, delta: number): void => {
    setCart((prev) =>
      prev.map((item) => {
        if (item.variantId !== variantId) return item;
        const next = item.qty + delta;
        if (next < 1) return item;
        if (next > item.availableQty) {
          toast.error(`الكمية المتاحة من ${item.productName} ${item.availableQty} فقط`);
          return item;
        }
        return { ...item, qty: next };
      }),
    );
  };

  const setDiscount = (variantId: string, value: string): void => {
    setCart((prev) => prev.map((item) => (item.variantId === variantId ? { ...item, discountInput: value } : item)));
  };

  const removeItem = (variantId: string): void => {
    setCart((prev) => prev.filter((item) => item.variantId !== variantId));
  };

  const clearCart = (): void => {
    if (cart.length === 0) return;
    setCart([]);
    toast.show('تم تفريغ السلة', 'info');
  };

  const lineStates = useMemo(() => {
    return cart.map((item) => {
      const gross = item.unitPriceMinor * item.qty;
      const maxMinor = maxLineDiscountMinor(item.unitPriceMinor, item.qty, config.maxCashierDiscountBp);
      const raw = item.discountInput.trim();
      let discountMinor = 0;
      let error: string | null = null;
      if (raw) {
        const parsed = parseMoneyInput(raw, digits);
        if (parsed === null) error = 'قيمة خصم غير صالحة';
        else if (parsed > gross) error = 'الخصم يتجاوز قيمة البند';
        else if (parsed > maxMinor)
          error = `يتجاوز حد الخصم المسموح (${money(maxMinor, config)})`;
        else discountMinor = parsed;
      }
      return { discountMinor, error, maxMinor };
    });
  }, [cart, config, digits]);

  const hasLineErrors = lineStates.some((state) => state.error !== null);

  const totals = useMemo(
    () =>
      computeCartTotals(
        cart.map((item, index) => ({
          unitPriceMinor: item.unitPriceMinor,
          qty: item.qty,
          discountMinor: lineStates[index]?.discountMinor ?? 0,
          taxRateBp: item.taxRateBp,
        })),
        config.pricesIncludeTax,
      ),
    [cart, config.pricesIncludeTax, lineStates],
  );

  const itemCount = cart.reduce((sum, item) => sum + item.qty, 0);
  const cartQtyByVariant = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of cart) map.set(item.variantId, item.qty);
    return map;
  }, [cart]);

  const openPayment = useCallback(() => {
    if (cart.length === 0) {
      toast.error('السلة فارغة؛ أضف صنفاً واحداً على الأقل');
      return;
    }
    if (hasLineErrors) {
      toast.error('صحح أخطاء الخصم في السلة أولاً');
      return;
    }
    setCheckoutError(null);
    setPaymentOpen(true);
  }, [cart.length, hasLineErrors, toast]);

  // اختصارات لوحة المفاتيح: F2 لشريط الباركود، F9 لفتح شاشة الدفع
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'F2') {
        event.preventDefault();
        barcodeRef.current?.focus();
        barcodeRef.current?.select();
      } else if (event.key === 'F9') {
        event.preventDefault();
        if (!paymentOpen) openPayment();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, openPayment, paymentOpen]);

  const confirmSale = async (payments: PaymentInput[], note: string | undefined): Promise<void> => {
    setSubmitting(true);
    setCheckoutError(null);
    try {
      const lines = cart.map((item, index) => ({
        variantId: item.variantId,
        qty: item.qty,
        discountMinor: lineStates[index]?.discountMinor ?? 0,
      }));
      const result = await call<CheckoutResult>('sales.checkout', {
        lines,
        payments,
        customerId: customer?.id || undefined,
        note,
      });
      setPaymentOpen(false);
      setLastSale({ saleId: result.saleId, receipt: result.receipt, localInvoiceNo: result.localInvoiceNo });
      setReceiptOpen(true);
      setCart([]);
      setCustomer(null);
      toast.success(`تم إتمام البيع — إيصال ${result.localInvoiceNo}`);
      void loadCatalog();
    } catch (error) {
      setCheckoutError(errorMessage(error));
      if (errorCode(error) === 'INSUFFICIENT_ALLOCATION' || errorCode(error) === 'PRODUCT_UNAVAILABLE') {
        void loadCatalog();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const priceInsight = config.pricesIncludeTax
    ? `الأسعار شاملة ضريبة القيمة المضافة (${config.vatRateBp / 100}%)`
    : `الأسعار غير شاملة ضريبة القيمة المضافة (${config.vatRateBp / 100}%)`;

  return (
    <div className="pos-page">
      <div className="pos-page-head">
        <div>
          <h1 className="pos-page-title">نقطة البيع</h1>
          <p className="pos-page-subtitle">
            {priceInsight} · حد الخصم المسموح {config.maxCashierDiscountBp / 100}% · البيع يُخصم من مخصصات هذا الجهاز
          </p>
        </div>
      </div>

      {lastSale && !receiptOpen ? (
        <div className="pos-success-box" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <span>
            تم حفظ البيع الأخير <strong>{lastSale.localInvoiceNo}</strong> بإجمالي{' '}
            <strong>{money(lastSale.receipt.totalMinor, config)}</strong> وسيُزامن مع الخادم تلقائياً.
          </span>
          <Button variant="secondary" size="sm" onClick={() => setReceiptOpen(true)}>
            عرض / طباعة الإيصال
          </Button>
        </div>
      ) : null}

      <div className="checkout-grid">
        {/* الكتالوج — يظهر يميناً في RTL */}
        <div className="checkout-col">
          <Card padded>
            <div className="barcode-row">
              <Input
                ref={barcodeRef}
                className="barcode-input"
                value={barcodeInput}
                onChange={(event) => setBarcodeInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleBarcode();
                  }
                }}
                placeholder="امسح الباركود أو اكتبه ثم اضغط Enter… (F2)"
                aria-label="الباركود"
                autoFocus={active}
              />
              <Button variant="secondary" onClick={() => void handleBarcode()} loading={barcodeBusy}>
                إضافة بالباركود
              </Button>
            </div>
            <div className="pos-toolbar" style={{ alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 220 }}>
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="ابحث بالاسم أو الكود أو SKU أو اللون أو المقاس…"
                  aria-label="بحث في الكتالوج"
                />
              </div>
              <label className="erp-checkbox" style={{ whiteSpace: 'nowrap' }}>
                <input
                  type="checkbox"
                  checked={!onlyAvailable}
                  onChange={(event) => setOnlyAvailable(!event.target.checked)}
                />
                <span>إظهار غير المتوفر</span>
              </label>
            </div>

            <div style={{ marginTop: 12 }}>
              {loadingResults && results.length === 0 ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: 34 }}>
                  <Spinner />
                </div>
              ) : results.length === 0 ? (
                <EmptyState
                  title="لا توجد أصناف لعرضها"
                  description={
                    onlyAvailable
                      ? 'لا توجد كميات مخصصة قابلة للبيع لهذا الجهاز حالياً. يمكنك إظهار الأصناف غير المتوفرة أو تحديث المزامنة لسحب المخصصات الجديدة.'
                      : 'جرّب تعديل عبارة البحث، أو تأكد من تنزيل الكتالوج عبر المزامنة.'
                  }
                />
              ) : (
                <div className="product-grid">
                  {results.map((variant) => {
                    const inCart = cartQtyByVariant.get(variant.variantId) ?? 0;
                    const unavailable = variant.availableQty <= 0;
                    return (
                      <button
                        key={variant.variantId}
                        type="button"
                        className="product-card"
                        disabled={unavailable}
                        onClick={() => addToCart(variant)}
                        title={unavailable ? 'غير متاح للبيع على هذا الجهاز' : `إضافة ${variant.productName} إلى السلة`}
                      >
                        <span className="product-card__name">{variant.productName}</span>
                        <span className="product-card__variant">
                          {variantSubtitle(variant) || '—'}
                          {variant.brandName ? ` · ${variant.brandName}` : ''}
                        </span>
                        <span className="product-card__sku ltr" style={{ textAlign: 'right' }}>
                          {variant.sku}
                          {variant.barcode ? ` · ${variant.barcode}` : ''}
                        </span>
                        <span className="product-card__footer">
                          <span className="product-card__price">{money(variant.retailPriceMinor, config)}</span>
                          <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            {inCart > 0 ? <span className="qty-pill qty-pill--gold">بالسلة {inCart}</span> : null}
                            <span className={`qty-pill${unavailable ? ' qty-pill--empty' : ''}`}>
                              {unavailable ? 'غير متاح' : `المتاح ${variant.availableQty}`}
                            </span>
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </Card>
        </div>

        {/* السلة */}
        <div className="checkout-col">
          <Card
            padded
            title={`السلة (${itemCount} قطعة)`}
            actions={
              <Button variant="ghost" size="sm" onClick={clearCart} disabled={cart.length === 0 || submitting}>
                تفريغ السلة
              </Button>
            }
          >
            <div className="cart-customer">
              {customer ? (
                <>
                  <div className="cart-customer__info">
                    <span className="cart-customer__name">{customer.name}</span>
                    <span className="cart-customer__meta">
                      {customer.phone ? <span className="ltr">{customer.phone}</span> : 'بدون هاتف'}
                      {' · '}مستحق: {money(customer.balanceMinor, config)}
                      {' · '}حد ائتماني: {money(customer.creditLimitMinor, config)}
                      {customer.pendingSync ? ' · بانتظار المزامنة' : ''}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <Button variant="secondary" size="sm" onClick={() => setCustomerOpen(true)}>
                      تغيير
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setCustomer(null)}>
                      إزالة
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div className="cart-customer__info">
                    <span className="cart-customer__name">بدون عميل</span>
                    <span className="cart-customer__meta">بيع نقدي — اختر عميلاً للبيع الآجل أو لتسجيل النقاط</span>
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => setCustomerOpen(true)}>
                    + اختيار عميل
                  </Button>
                </>
              )}
            </div>

            {cart.length === 0 ? (
              <EmptyState
                title="السلة فارغة"
                description="ابحث عن صنف أو امسح الباركود لإضافته إلى السلة، ثم اضغط «إتمام البيع» (F9)."
              />
            ) : (
              <div className="cart-items">
                {cart.map((item, index) => {
                  const discount = lineStates[index];
                  const gross = item.unitPriceMinor * item.qty;
                  const lineTotal = gross - (discount?.discountMinor ?? 0);
                  return (
                    <div key={item.variantId} className={`cart-item${discount?.error ? ' cart-item--error' : ''}`}>
                      <div className="cart-item__top">
                        <div>
                          <div className="cart-item__name">{item.productName}</div>
                          <div className="cart-item__meta">
                            {variantSubtitle(item) || '—'} · <span className="ltr">{item.sku}</span> ·{' '}
                            {money(item.unitPriceMinor, config)}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="payment-line__remove"
                          onClick={() => removeItem(item.variantId)}
                          aria-label={`حذف ${item.productName}`}
                        >
                          حذف
                        </button>
                      </div>
                      <div className="cart-item__controls">
                        <div className="stepper">
                          <button
                            type="button"
                            onClick={() => changeQty(item.variantId, -1)}
                            disabled={item.qty <= 1}
                            aria-label="إنقاص الكمية"
                          >
                            −
                          </button>
                          <span className="stepper__value">{item.qty}</span>
                          <button
                            type="button"
                            onClick={() => changeQty(item.variantId, 1)}
                            disabled={item.qty >= item.availableQty}
                            aria-label="زيادة الكمية"
                          >
                            +
                          </button>
                        </div>
                        <label className="cart-item__discount">
                          خصم
                          <input
                            className="erp-input ltr"
                            value={item.discountInput}
                            onChange={(event) => setDiscount(item.variantId, event.target.value)}
                            placeholder="0.00"
                            inputMode="decimal"
                            aria-label={`خصم ${item.productName}`}
                          />
                        </label>
                        <span className="cart-item__line-total">{money(lineTotal, config)}</span>
                      </div>
                      <div className="cart-item__meta">
                        أقصى خصم مسموح: {money(discount?.maxMinor ?? 0, config)} · المتاح على الجهاز:{' '}
                        {item.availableQty}
                      </div>
                      {discount?.error ? (
                        <div className="cart-item__error" role="alert">
                          {discount.error}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="cart-totals">
              <div className="cart-totals__row">
                <span>الإجمالي قبل الضريبة</span>
                <span>{money(totals.subtotalMinor, config)}</span>
              </div>
              <div className="cart-totals__row">
                <span>الخصم</span>
                <span>{money(totals.discountMinor, config)}</span>
              </div>
              <div className="cart-totals__row">
                <span>ضريبة القيمة المضافة</span>
                <span>{money(totals.taxMinor, config)}</span>
              </div>
              <div className="cart-totals__row cart-totals__row--grand">
                <span>الإجمالي المستحق</span>
                <span>{money(totals.totalMinor, config)}</span>
              </div>
            </div>

            <div className="cart-actions">
              <Button size="lg" onClick={openPayment} disabled={cart.length === 0 || submitting}>
                إتمام البيع (F9)
              </Button>
            </div>
          </Card>
        </div>
      </div>

      <CustomerDialog
        open={customerOpen}
        config={config}
        selectedId={customer?.id}
        onClose={() => setCustomerOpen(false)}
        onSelect={(selected) => setCustomer(selected)}
      />

      <PaymentDialog
        open={paymentOpen}
        totalMinor={totals.totalMinor}
        customer={customer}
        config={config}
        submitting={submitting}
        error={checkoutError}
        onClose={() => {
          if (!submitting) setPaymentOpen(false);
        }}
        onConfirm={(payments, note) => void confirmSale(payments, note)}
      />

      <ReceiptModal
        open={receiptOpen}
        receipt={lastSale?.receipt ?? null}
        saleId={lastSale?.saleId ?? null}
        onClose={() => setReceiptOpen(false)}
      />
    </div>
  );
}
