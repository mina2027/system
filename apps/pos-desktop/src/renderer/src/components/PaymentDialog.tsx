import { useEffect, useMemo, useState } from 'react';
import { Button, Field, Input, Modal, Textarea } from '@erp/ui';
import type { CustomerView, PaymentInput, PaymentMethod, PosConfig } from '../../../shared/types';
import { money, parseMoneyInput } from '../lib/format';
import { paymentMethodLabel } from '../lib/labels';

const METHODS: PaymentMethod[] = ['cash', 'card', 'bank_transfer', 'wallet'];
const CASH_BILLS_MINOR = [5000, 10000, 20000, 50000];

export function PaymentDialog({
  open,
  totalMinor,
  customer,
  config,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  totalMinor: number;
  customer: CustomerView | null;
  config: PosConfig;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (payments: PaymentInput[], note: string | undefined) => void;
}) {
  const digits = config.currencyFractionDigits;
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [amountInput, setAmountInput] = useState('');
  const [payments, setPayments] = useState<PaymentInput[]>([]);
  const [note, setNote] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMethod('cash');
      setAmountInput('');
      setPayments([]);
      setNote('');
      setLocalError(null);
    }
  }, [open]);

  const summary = useMemo(() => {
    let remaining = totalMinor;
    const lines = payments.map((payment) => {
      const applied = Math.min(payment.amountMinor, Math.max(0, remaining));
      remaining -= applied;
      return { payment, applied };
    });
    const paidTotal = payments.reduce((sum, payment) => sum + payment.amountMinor, 0);
    const appliedTotal = totalMinor - Math.max(0, remaining);
    const changeMinor = paidTotal - appliedTotal;
    const cashApplied = lines
      .filter((line) => line.payment.method === 'cash')
      .reduce((sum, line) => sum + line.applied, 0);
    return { lines, remaining: Math.max(0, remaining), paidTotal, appliedTotal, changeMinor, cashApplied };
  }, [payments, totalMinor]);

  const creditAvailable = customer ? customer.creditLimitMinor - customer.balanceMinor : 0;
  const excessNonCash = summary.changeMinor > 0 && summary.cashApplied < summary.changeMinor;

  const addPayment = (rawMethod: PaymentMethod, rawAmount: string | number): void => {
    setLocalError(null);
    const minor = typeof rawAmount === 'number' ? rawAmount : parseMoneyInput(rawAmount, digits);
    if (minor === null || minor <= 0) {
      setLocalError('أدخل مبلغاً صحيحاً أكبر من صفر');
      return;
    }
    if (rawMethod !== 'cash' && minor > summary.remaining) {
      setLocalError(
        summary.remaining <= 0
          ? 'تمت تغطية إجمالي الفاتورة بالكامل'
          : `الدفع بغير النقد يجب ألا يتجاوز المتبقي (${money(summary.remaining, config)})`,
      );
      return;
    }
    setPayments((prev) => [...prev, { method: rawMethod, amountMinor: minor }]);
    setAmountInput('');
  };

  const addRemainingAsCash = (): void => {
    if (summary.remaining <= 0) return;
    addPayment('cash', summary.remaining);
  };

  const removePayment = (index: number): void => {
    setPayments((prev) => prev.filter((_, i) => i !== index));
    setLocalError(null);
  };

  const confirm = (): void => {
    setLocalError(null);
    if (totalMinor > 0 && payments.length === 0 && !customer) {
      setLocalError('أضف دفعة واحدة على الأقل أو اختر عميلاً للبيع الآجل');
      return;
    }
    if (summary.remaining > 0 && !customer) {
      setLocalError(`المبلغ المتبقي (${money(summary.remaining, config)}) يتطلب اختيار عميل لتسجيله آجلاً`);
      return;
    }
    if (excessNonCash) {
      setLocalError('المبلغ الزائد يمكن رده نقداً فقط؛ عدّل الدفعات');
      return;
    }
    if (summary.remaining > 0 && customer && summary.remaining > Math.max(0, creditAvailable)) {
      setLocalError(
        `المبلغ الآجل يتجاوز الحد الائتماني المتاح للعميل (المتاح ${money(Math.max(0, creditAvailable), config)})`,
      );
      return;
    }
    onConfirm(payments, note.trim() || undefined);
  };

  const displayError = localError ?? error;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="إتمام البيع — الدفع"
      size="md"
      closeOnOverlay={!submitting}
      footer={
        <div className="modal-actions">
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            رجوع للسلة
          </Button>
          <Button onClick={confirm} loading={submitting}>
            تأكيد البيع
          </Button>
        </div>
      }
    >
      <div className="modal-stack">
        {displayError ? (
          <div className="pos-error-box" role="alert">
            {displayError}
          </div>
        ) : null}

        <div className="payment-summary">
          <div className="payment-summary__row payment-summary__row--grand">
            <span>إجمالي الفاتورة</span>
            <span>{money(totalMinor, config)}</span>
          </div>
          <div className="payment-summary__row">
            <span>العميل</span>
            <span>{customer ? `${customer.name} — الحد الائتماني المتاح ${money(Math.max(0, creditAvailable), config)}` : 'بدون عميل (بيع نقدي)'}</span>
          </div>
        </div>

        <div className="payment-methods" role="group" aria-label="طريقة الدفع">
          {METHODS.map((item) => (
            <button
              key={item}
              type="button"
              className={`payment-method${method === item ? ' payment-method--active' : ''}`}
              onClick={() => setMethod(item)}
            >
              {paymentMethodLabel(item)}
            </button>
          ))}
        </div>

        <div className="payment-entry">
          <Field label="طريقة الدفع">
            <select
              className="erp-select"
              value={method}
              onChange={(event) => setMethod(event.target.value as PaymentMethod)}
            >
              {METHODS.map((item) => (
                <option key={item} value={item}>
                  {paymentMethodLabel(item)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={`المبلغ (${config.currency})`}>
            <Input
              className="ltr"
              value={amountInput}
              onChange={(event) => setAmountInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addPayment(method, amountInput);
                }
              }}
              inputMode="decimal"
              placeholder="0.00"
            />
          </Field>
          <Button variant="secondary" onClick={() => addPayment(method, amountInput)}>
            إضافة دفعة
          </Button>
        </div>

        <div className="quick-amounts">
          <button type="button" className="quick-amount" onClick={addRemainingAsCash} disabled={summary.remaining <= 0}>
            دفع المتبقي نقداً
          </button>
          {CASH_BILLS_MINOR.map((bill) => (
            <button
              key={bill}
              type="button"
              className="quick-amount"
              onClick={() => addPayment('cash', bill)}
              disabled={summary.remaining <= 0}
            >
              {money(bill, config)}
            </button>
          ))}
        </div>

        {payments.length > 0 ? (
          <div className="payment-lines">
            {summary.lines.map((line, index) => (
              <div key={`${line.payment.method}-${index}`} className="payment-line">
                <span>
                  <strong>{paymentMethodLabel(line.payment.method)}</strong> — {money(line.payment.amountMinor, config)}
                  {line.applied < line.payment.amountMinor ? (
                    <span className="text-warning">
                      {' '}
                      (المُطبّق {money(line.applied, config)})
                    </span>
                  ) : null}
                </span>
                <button type="button" className="payment-line__remove" onClick={() => removePayment(index)} disabled={submitting}>
                  حذف
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <div className="payment-summary">
          <div className="payment-summary__row">
            <span>إجمالي المدفوعات</span>
            <span>{money(summary.paidTotal, config)}</span>
          </div>
          {summary.remaining > 0 ? (
            <div className="payment-summary__row payment-summary__row--grand text-danger">
              <span>المتبقي</span>
              <span>{money(summary.remaining, config)}</span>
            </div>
          ) : (
            <div className="payment-summary__row payment-summary__row--grand">
              <span>الباقي للعميل</span>
              <span className={summary.changeMinor > 0 ? 'text-success' : undefined}>
                {money(Math.max(0, summary.changeMinor), config)}
              </span>
            </div>
          )}
        </div>

        {summary.remaining > 0 && customer ? (
          <div className="pos-warn-box">
            سيُسجل المبلغ المتبقي ({money(summary.remaining, config)}) على حساب العميل {customer.name} كبيع آجل.
            {summary.remaining > Math.max(0, creditAvailable)
              ? ` تنبيه: المبلغ يتجاوز الحد الائتماني المتاح (${money(Math.max(0, creditAvailable), config)}).`
              : ''}
          </div>
        ) : null}
        {summary.remaining > 0 && !customer ? (
          <div className="pos-info-box">
            لإتمام البيع بالكامل الآن أضف دفعات تغطي الإجمالي. لتسجيل مبلغ آجل اختر عميلاً من السلة أولاً.
          </div>
        ) : null}

        <Field label="ملاحظات على الفاتورة (اختياري)">
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={2} />
        </Field>
      </div>
    </Modal>
  );
}
