import { useEffect, useMemo, useState } from 'react';
import { Button, Field, Input, Modal, Textarea, useToast } from '@erp/ui';
import type { PosConfig, ReturnView, SaleDetail } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { money } from '../lib/format';
import { estimateReturnRefund } from '../lib/invoice-math';
import { REFUND_METHOD_LABELS } from '../lib/labels';

const QUICK_REASONS = ['مقاس غير مناسب', 'عيب مصنعي', 'العميل غير راضٍ', 'خطأ في البيع', 'استبدال بصنف آخر'];

export function ReturnDialog({
  open,
  sale,
  config,
  onClose,
  onDone,
}: {
  open: boolean;
  sale: SaleDetail | null;
  config: PosConfig;
  onClose: () => void;
  onDone: (result: ReturnView) => void;
}) {
  const toast = useToast();
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [refundMethod, setRefundMethod] = useState<'cash' | 'card' | 'bank_transfer' | 'credit'>('cash');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open && sale) {
      setQuantities({});
      setReason('');
      setRefundMethod('cash');
      setNote('');
      setError(null);
    }
  }, [open, sale]);

  const hasCustomer = Boolean(sale?.customerName);

  const selected = useMemo(() => {
    const map = new Map<string, number>();
    if (!sale) return map;
    for (const line of sale.lines) {
      const raw = (quantities[line.id] ?? '').trim();
      if (!raw) continue;
      if (!/^\d+$/.test(raw)) continue;
      const qty = Number(raw);
      const remaining = line.qty - line.returnedQty;
      if (qty > 0 && qty <= remaining) map.set(line.id, qty);
    }
    return map;
  }, [quantities, sale]);

  const estimate = useMemo(() => {
    if (!sale) return { subtotalMinor: 0, taxMinor: 0, totalMinor: 0 };
    return estimateReturnRefund(sale, selected);
  }, [sale, selected]);

  const totalSelectedQty = Array.from(selected.values()).reduce((sum, qty) => sum + qty, 0);

  if (!sale) return null;

  const fillAll = (): void => {
    const next: Record<string, string> = {};
    for (const line of sale.lines) {
      const remaining = line.qty - line.returnedQty;
      if (remaining > 0) next[line.id] = String(remaining);
    }
    setQuantities(next);
  };

  const submit = async (): Promise<void> => {
    setError(null);
    if (totalSelectedQty <= 0) {
      setError('حدد كمية صحيحة (أكبر من صفر) لبند واحد على الأقل');
      return;
    }
    // التحقق من عدم إدخال كميات غير صالحة في الحقول
    for (const line of sale.lines) {
      const raw = (quantities[line.id] ?? '').trim();
      if (!raw) continue;
      const remaining = line.qty - line.returnedQty;
      if (!/^\d+$/.test(raw) || Number(raw) > remaining) {
        setError(`كمية الإرجاع للصنف ${line.sku} غير صالحة (المتبقي ${remaining})`);
        return;
      }
    }
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      setError('سبب الإرجاع مطلوب (3 أحرف على الأقل)');
      return;
    }
    if (refundMethod === 'credit' && !hasCustomer) {
      setError('الاسترداد كرصيد للعميل يتطلب أن تكون الفاتورة مسجلة على عميل');
      return;
    }
    setSubmitting(true);
    try {
      const result = await call<ReturnView>('returns.create', {
        saleId: sale.id,
        lines: Array.from(selected.entries()).map(([saleLineId, qty]) => ({ saleLineId, qty })),
        reason: trimmedReason,
        refundMethod,
        note: note.trim() || undefined,
      });
      toast.success(`تم تسجيل المرتجع ${result.localReturnNo} وسيُرسل للخادم للفحص والاعتماد`);
      onDone(result);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const returnable = sale.lines.filter((line) => line.qty - line.returnedQty > 0);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`إرجاع أصناف — فاتورة ${sale.localInvoiceNo}`}
      size="lg"
      closeOnOverlay={!submitting}
      footer={
        <div className="modal-actions">
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            إلغاء
          </Button>
          <Button variant="secondary" onClick={fillAll} disabled={submitting || returnable.length === 0}>
            إرجاع كل الأصناف المتبقية
          </Button>
          <Button onClick={() => void submit()} loading={submitting} disabled={submitting}>
            تسجيل المرتجع ({money(estimate.totalMinor, config)})
          </Button>
        </div>
      }
    >
      <div className="modal-stack">
        {error ? (
          <div className="pos-error-box" role="alert">
            {error}
          </div>
        ) : null}
        <div className="pos-info-box">
          المرتجع يُسجَّل محلياً بحالة «بانتظار الفحص». لا يعود الصنف قابلاً للبيع إلا بعد اعتماد الفحص وإعادة إدخاله
          للمخزون من لوحة التحكم. تسجيل المرتجع الآن يُنشئ قيد الاسترداد على الخادم عند المزامنة.
        </div>

        <div className="return-checks">
          {sale.lines.map((line) => {
            const remaining = line.qty - line.returnedQty;
            const disabled = remaining <= 0;
            const raw = quantities[line.id] ?? '';
            const invalid = raw.trim() !== '' && (!/^\d+$/.test(raw.trim()) || Number(raw) > remaining);
            return (
              <div key={line.id} className={`return-line${disabled ? ' return-line--disabled' : ''}`}>
                <div>
                  <div className="return-line__name">
                    {line.productName}
                    <span className="return-line__meta">
                      {' '}
                      — {[line.colorName, line.sizeName].filter(Boolean).join(' / ')}
                    </span>
                  </div>
                  <div className="return-line__meta">
                    <span className="ltr">{line.sku}</span> · السعر {money(line.unitPriceMinor, config)} · المشترى {line.qty} ·
                    المرتجع سابقاً {line.returnedQty} · المتبقي {remaining}
                  </div>
                </div>
                <Input
                  className="ltr"
                  value={raw}
                  onChange={(event) =>
                    setQuantities((prev) => ({ ...prev, [line.id]: event.target.value.replace(/[^\d]/g, '') }))
                  }
                  placeholder="0"
                  inputMode="numeric"
                  disabled={disabled || submitting}
                  invalid={invalid}
                  aria-label={`كمية الإرجاع من ${line.productName}`}
                />
              </div>
            );
          })}
        </div>

        <div className="form-grid">
          <Field label="طريقة الاسترداد" required>
            <select
              className="erp-select"
              value={refundMethod}
              onChange={(event) => setRefundMethod(event.target.value as typeof refundMethod)}
              disabled={submitting}
            >
              <option value="cash">{REFUND_METHOD_LABELS.cash}</option>
              <option value="card">{REFUND_METHOD_LABELS.card}</option>
              <option value="bank_transfer">{REFUND_METHOD_LABELS.bank_transfer}</option>
              <option value="credit" disabled={!hasCustomer}>
                {REFUND_METHOD_LABELS.credit}
                {!hasCustomer ? ' — يتطلب عميلاً' : ''}
              </option>
            </select>
          </Field>
          <Field label="قيمة الاسترداد التقديرية">
            <div className="summary-tile" style={{ padding: '6px 10px' }}>
              <div className="summary-tile__value">{money(estimate.totalMinor, config)}</div>
              <div className="summary-tile__hint">
                قبل الضريبة {money(estimate.subtotalMinor, config)} · الضريبة {money(estimate.taxMinor, config)}
              </div>
            </div>
          </Field>
          <Field label="سبب الإرجاع" required className="span-2">
            <Input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="مثال: مقاس غير مناسب"
              maxLength={200}
              disabled={submitting}
            />
          </Field>
          <div className="span-2 quick-amounts">
            {QUICK_REASONS.map((item) => (
              <button key={item} type="button" className="quick-amount" onClick={() => setReason(item)} disabled={submitting}>
                {item}
              </button>
            ))}
          </div>
          <Field label="ملاحظات (اختياري)" className="span-2">
            <Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} disabled={submitting} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
