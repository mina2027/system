import { useState } from 'react';
import { Button, Modal, useToast } from '@erp/ui';
import type { Receipt } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { money, timeOnly } from '../lib/format';
import { paymentMethodLabel } from '../lib/labels';

function receiptConfig(receipt: Receipt) {
  return { currency: receipt.currency, currencyFractionDigits: receipt.currencyFractionDigits };
}

export function ReceiptView({ receipt }: { receipt: Receipt }) {
  const cfg = receiptConfig(receipt);
  return (
    <div className="receipt-preview" dir="rtl">
      {receipt.copyLabel ? <div className="receipt-preview__center receipt-preview__muted">{receipt.copyLabel}</div> : null}
      <div className="receipt-preview__center">
        <div className="receipt-preview__title">{receipt.companyName}</div>
        <div className="receipt-preview__muted">
          {receipt.branchName ? (
            <>
              {receipt.branchName}
              <br />
            </>
          ) : null}
          {receipt.address ? (
            <>
              {receipt.address}
              <br />
            </>
          ) : null}
          {receipt.phone ? (
            <>
              هاتف: <span className="ltr">{receipt.phone}</span>
              <br />
            </>
          ) : null}
          {receipt.taxNumber ? (
            <>
              الرقم الضريبي: <span className="ltr">{receipt.taxNumber}</span>
            </>
          ) : null}
        </div>
      </div>
      <hr className="receipt-preview__sep" />
      <table className="receipt-preview__table">
        <tbody>
          <tr>
            <td>رقم الإيصال: {receipt.localInvoiceNo}</td>
            <td className="receipt-preview__amount">{receipt.invoiceNo ?? ''}</td>
          </tr>
          <tr>
            <td colSpan={2}>
              التاريخ: {receipt.occurredAt ? new Date(receipt.occurredAt).toLocaleDateString('ar-EG') : '—'} —{' '}
              {timeOnly(receipt.occurredAt, cfg)}
            </td>
          </tr>
          <tr>
            <td colSpan={2}>الكاشير: {receipt.cashierName ?? '—'}</td>
          </tr>
          {receipt.customerName ? (
            <tr>
              <td colSpan={2}>العميل: {receipt.customerName}</td>
            </tr>
          ) : null}
          {!receipt.invoiceNo ? (
            <tr>
              <td colSpan={2} className="receipt-preview__muted">
                إيصال محلي — بانتظار المزامنة مع الخادم
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      <hr className="receipt-preview__sep" />
      <table className="receipt-preview__table">
        <tbody>
          {receipt.lines.map((line, index) => (
            <tr key={`${line.sku}-${index}`}>
              <td className="receipt-preview__item">
                {line.productName}
                {line.colorName || line.sizeName ? (
                  <div className="receipt-preview__sub">{[line.colorName, line.sizeName].filter(Boolean).join(' / ')}</div>
                ) : null}
                <div className="receipt-preview__sub">
                  {line.sku} × {line.qty} @ {money(line.unitPriceMinor, cfg)}
                </div>
                {line.discountMinor > 0 ? (
                  <div className="receipt-preview__sub">خصم: {money(line.discountMinor, cfg)}</div>
                ) : null}
              </td>
              <td className="receipt-preview__amount">{money(line.totalMinor, cfg)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <hr className="receipt-preview__sep" />
      <table className="receipt-preview__table">
        <tbody>
          <tr>
            <td>الإجمالي قبل الضريبة</td>
            <td className="receipt-preview__amount">{money(receipt.subtotalMinor, cfg)}</td>
          </tr>
          {receipt.discountMinor > 0 ? (
            <tr>
              <td>الخصم</td>
              <td className="receipt-preview__amount">{money(receipt.discountMinor, cfg)}</td>
            </tr>
          ) : null}
          <tr>
            <td>الضريبة (ق.م.أ)</td>
            <td className="receipt-preview__amount">{money(receipt.taxMinor, cfg)}</td>
          </tr>
          <tr className="receipt-preview__grand">
            <td>الإجمالي</td>
            <td className="receipt-preview__amount">{money(receipt.totalMinor, cfg)}</td>
          </tr>
        </tbody>
      </table>
      <hr className="receipt-preview__sep" />
      <table className="receipt-preview__table">
        <tbody>
          {receipt.payments.map((payment, index) => (
            <tr key={`${payment.method}-${index}`}>
              <td>{paymentMethodLabel(payment.method)}</td>
              <td className="receipt-preview__amount">{money(payment.amountMinor, cfg)}</td>
            </tr>
          ))}
          {receipt.changeMinor > 0 ? (
            <tr>
              <td>الباقي</td>
              <td className="receipt-preview__amount">{money(receipt.changeMinor, cfg)}</td>
            </tr>
          ) : null}
          {receipt.receivableMinor > 0 ? (
            <tr>
              <td>آجل (مستحق على العميل)</td>
              <td className="receipt-preview__amount">{money(receipt.receivableMinor, cfg)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {receipt.status === 'void' ? <div className="receipt-preview__void">فاتورة ملغاة</div> : null}
      {receipt.copyLabel ? <hr className="receipt-preview__sep" /> : null}
      <div className="receipt-preview__center receipt-preview__muted" style={{ marginTop: 8 }}>
        {receipt.receiptFooter}
      </div>
    </div>
  );
}

export function ReceiptModal({
  open,
  receipt,
  saleId,
  onClose,
}: {
  open: boolean;
  receipt: Receipt | null;
  saleId: string | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const [printing, setPrinting] = useState<string | null>(null);

  const print = async (copyLabel: string) => {
    if (!saleId) return;
    setPrinting(copyLabel);
    try {
      const result = await call<{ printed: boolean; reason?: string }>('sales.print', { id: saleId, copyLabel });
      if (result.printed) toast.success(`تم إرسال ${copyLabel} إلى الطابعة`);
      else toast.error(result.reason || 'تعذرت الطباعة؛ تأكد من توصيل الطابعة');
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPrinting(null);
    }
  };

  return (
    <Modal
      open={open && Boolean(receipt)}
      onClose={onClose}
      title="الإيصال"
      size="sm"
      footer={
        <div className="modal-actions">
          <Button variant="secondary" onClick={() => void print('نسخة المحل')} loading={printing === 'نسخة المحل'} disabled={!saleId}>
            طباعة نسخة المحل
          </Button>
          <Button onClick={() => void print('نسخة العميل')} loading={printing === 'نسخة العميل'} disabled={!saleId}>
            طباعة نسخة العميل
          </Button>
          <Button variant="ghost" onClick={onClose}>
            إغلاق
          </Button>
        </div>
      }
    >
      {receipt ? <ReceiptView receipt={receipt} /> : null}
    </Modal>
  );
}
