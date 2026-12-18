import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, Field, Input, Modal, Spinner, Textarea, useToast } from '@erp/ui';
import type { CashMovementInput, CashMovementView, PosConfig, ShiftView } from '../../../shared/types';
import { call, errorMessage } from '../lib/pos';
import { dateTime, minorToAmountInput, money, parseMoneyInput, timeOnly } from '../lib/format';
import { SHIFT_STATUS_LABELS, syncStatusLabel, syncStatusTone } from '../lib/labels';

export function ShiftsScreen({
  config,
  shift,
  dataVersion,
  onShiftChanged,
}: {
  config: PosConfig;
  shift: ShiftView;
  dataVersion: number;
  onShiftChanged: () => Promise<void> | void;
}) {
  const toast = useToast();
  const digits = config.currencyFractionDigits;

  const [movements, setMovements] = useState<CashMovementView[]>([]);
  const [history, setHistory] = useState<ShiftView[]>([]);
  const [loading, setLoading] = useState(false);

  const [movementKind, setMovementKind] = useState<CashMovementInput['direction'] | null>(null);
  const [movementAmount, setMovementAmount] = useState('');
  const [movementReason, setMovementReason] = useState('');
  const [movementError, setMovementError] = useState<string | null>(null);
  const [movementSaving, setMovementSaving] = useState(false);

  const [closeOpen, setCloseOpen] = useState(false);
  const [countedInput, setCountedInput] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [closeResult, setCloseResult] = useState<ShiftView | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [movs, hist] = await Promise.all([
        call<CashMovementView[]>('shifts.movements', { shiftId: shift.id }),
        call<ShiftView[]>('shifts.history', { limit: 30 }),
      ]);
      setMovements(movs);
      setHistory(hist);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [shift.id, toast]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const expectedNow = shift.expectedCashNowMinor ?? shift.expectedCashMinor ?? 0;

  const openMovement = (kind: CashMovementInput['direction']): void => {
    setMovementKind(kind);
    setMovementAmount('');
    setMovementReason('');
    setMovementError(null);
  };

  const saveMovement = async (): Promise<void> => {
    if (!movementKind) return;
    setMovementError(null);
    const amountMinor = parseMoneyInput(movementAmount, digits);
    if (amountMinor === null || amountMinor <= 0) {
      setMovementError('أدخل مبلغاً صحيحاً أكبر من صفر');
      return;
    }
    const reason = movementReason.trim();
    if (reason.length < 2) {
      setMovementError('سبب الحركة النقدية مطلوب');
      return;
    }
    if (movementKind === 'out' && amountMinor > expectedNow) {
      setMovementError(`المبلغ المسحوب يتجاوز النقدية المتوقعة في الدرج (${money(expectedNow, config)})`);
      return;
    }
    setMovementSaving(true);
    try {
      await call<CashMovementView>('shifts.addMovement', {
        direction: movementKind,
        amountMinor,
        reason,
      });
      toast.success(movementKind === 'in' ? 'تم تسجيل إضافة النقدية' : 'تم تسجيل سحب النقدية');
      setMovementKind(null);
      await load();
      await onShiftChanged();
    } catch (error) {
      setMovementError(errorMessage(error));
    } finally {
      setMovementSaving(false);
    }
  };

  const openClose = (): void => {
    setCountedInput(minorToAmountInput(expectedNow, digits));
    setCloseNote('');
    setCloseError(null);
    setCloseOpen(true);
  };

  const countedMinor = parseMoneyInput(countedInput, digits);
  const liveDifference = countedMinor === null ? null : countedMinor - expectedNow;

  const submitClose = async (): Promise<void> => {
    setCloseError(null);
    if (countedMinor === null || countedMinor < 0) {
      setCloseError('أدخل مبلغ النقدية المعدودة في الدرج بشكل صحيح');
      return;
    }
    setClosing(true);
    try {
      const closed = await call<ShiftView>('shifts.close', {
        countedCashMinor: countedMinor,
        note: closeNote.trim() || undefined,
      });
      setCloseOpen(false);
      setCloseResult(closed);
      toast.success('تم إغلاق الوردية وتسجيل الإغلاق في صندوق الصادر');
    } catch (error) {
      setCloseError(errorMessage(error));
    } finally {
      setClosing(false);
    }
  };

  const finishClose = async (): Promise<void> => {
    setCloseResult(null);
    await onShiftChanged();
  };

  return (
    <div className="pos-page">
      <div className="pos-page-head">
        <div>
          <h1 className="pos-page-title">الوردية الحالية</h1>
          <p className="pos-page-subtitle">
            فُتحت {dateTime(shift.openedAt, config)} بواسطة {shift.cashierName} · الصندوق: {shift.registerName || '—'}
            {shift.serverId ? (
              <>
                {' '}
                · <Badge tone={syncStatusTone(shift.syncStatus)}>{syncStatusLabel(shift.syncStatus)}</Badge>
              </>
            ) : (
              <>
                {' '}
                · <Badge tone="info">بانتظار المزامنة</Badge>
              </>
            )}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="secondary" onClick={() => openMovement('in')}>
            + إضافة نقدية
          </Button>
          <Button variant="secondary" onClick={() => openMovement('out')}>
            − سحب نقدية
          </Button>
          <Button variant="gold" onClick={openClose}>
            إغلاق الوردية
          </Button>
        </div>
      </div>

      <Card title="ملخص الصندوق" padded>
        <div className="summary-tiles">
          <div className="summary-tile">
            <div className="summary-tile__label">العهدة الافتتاحية</div>
            <div className="summary-tile__value">{money(shift.openingFloatMinor, config)}</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">مبيعات نقدية</div>
            <div className="summary-tile__value text-success">+ {money(shift.cashSalesMinor, config)}</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">مرتجعات نقدية</div>
            <div className="summary-tile__value text-danger">− {money(shift.cashRefundsMinor, config)}</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">إضافات نقدية</div>
            <div className="summary-tile__value text-success">+ {money(shift.cashInMinor, config)}</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">مسحوبات نقدية</div>
            <div className="summary-tile__value text-danger">− {money(shift.cashOutMinor, config)}</div>
          </div>
          <div className="summary-tile" style={{ background: 'var(--erp-primary-soft)', borderColor: '#bfe0d8' }}>
            <div className="summary-tile__label">النقدية المتوقعة في الدرج</div>
            <div className="summary-tile__value" style={{ fontSize: 20 }}>
              {money(expectedNow, config)}
            </div>
            <div className="summary-tile__hint">العهدة + النقدي − المرتجعات النقدية + الإضافات − المسحوبات</div>
          </div>
        </div>
        <div className="summary-tiles" style={{ marginTop: 10 }}>
          <div className="summary-tile">
            <div className="summary-tile__label">مبيعات البطاقات والتحويلات</div>
            <div className="summary-tile__value">{money(shift.cardSalesMinor, config)}</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">مبيعات المحافظ الإلكترونية</div>
            <div className="summary-tile__value">{money(shift.otherSalesMinor, config)}</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">إجمالي المبيعات (شامل الضريبة)</div>
            <div className="summary-tile__value">{money(shift.totalSalesMinor, config)}</div>
          </div>
          <div className="summary-tile">
            <div className="summary-tile__label">عدد الفواتير</div>
            <div className="summary-tile__value">{shift.invoiceCount}</div>
          </div>
        </div>
        {shift.note ? (
          <div className="pos-info-box" style={{ marginTop: 12 }}>
            <strong>ملاحظات الافتتاح:</strong> {shift.note}
          </div>
        ) : null}
      </Card>

      <div className="two-col--equal two-col">
        <Card
          title={`الحركات النقدية (${movements.length})`}
          padded={false}
          actions={
            <Button variant="ghost" size="sm" onClick={() => void load()} loading={loading}>
              تحديث
            </Button>
          }
        >
          {loading && movements.length === 0 ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 26 }}>
              <Spinner />
            </div>
          ) : movements.length === 0 ? (
            <div style={{ padding: 22, textAlign: 'center', color: 'var(--erp-muted)', fontSize: 12.5 }}>
              لا توجد حركات نقدية على هذه الوردية حتى الآن.
            </div>
          ) : (
            <div className="erp-table-wrap">
              <table className="erp-table erp-table--dense">
                <thead>
                  <tr>
                    <th>الوقت</th>
                    <th>النوع</th>
                    <th className="erp-align-end">المبلغ</th>
                    <th>السبب</th>
                    <th>المزامنة</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((movement) => (
                    <tr key={movement.id}>
                      <td>{timeOnly(movement.occurredAt, config)}</td>
                      <td>
                        <Badge tone={movement.direction === 'in' ? 'success' : 'warning'}>
                          {movement.direction === 'in' ? 'إضافة' : 'سحب'}
                        </Badge>
                      </td>
                      <td className="erp-align-end mono" style={{ fontWeight: 700 }}>
                        {movement.direction === 'in' ? '+' : '−'} {money(movement.amountMinor, config)}
                      </td>
                      <td>
                        {movement.reason}
                        {movement.syncMessage ? (
                          <div className="erp-muted" style={{ fontSize: 10.5 }}>
                            {movement.syncMessage}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <Badge tone={syncStatusTone(movement.syncStatus)}>
                          {syncStatusLabel(movement.syncStatus)}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card title="سجل الورديات" padded={false}>
          {history.length === 0 ? (
            <div style={{ padding: 22, textAlign: 'center', color: 'var(--erp-muted)', fontSize: 12.5 }}>
              لا يوجد سجل ورديات بعد.
            </div>
          ) : (
            <div className="erp-table-wrap">
              <table className="erp-table erp-table--dense">
                <thead>
                  <tr>
                    <th>الفتح</th>
                    <th>الإغلاق</th>
                    <th>الكاشير</th>
                    <th className="erp-align-end">المتوقع</th>
                    <th className="erp-align-end">المعدود</th>
                    <th className="erp-align-end">الفرق</th>
                    <th>الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((item) => {
                    const diff = item.differenceMinor;
                    return (
                      <tr key={item.id}>
                        <td>{dateTime(item.openedAt, config)}</td>
                        <td>{item.closedAt ? dateTime(item.closedAt, config) : '—'}</td>
                        <td>{item.cashierName}</td>
                        <td className="erp-align-end mono">
                          {item.expectedCashMinor === null ? '—' : money(item.expectedCashMinor, config)}
                        </td>
                        <td className="erp-align-end mono">
                          {item.countedCashMinor === null ? '—' : money(item.countedCashMinor, config)}
                        </td>
                        <td
                          className={`erp-align-end mono ${
                            diff === null || diff === 0 ? '' : diff > 0 ? 'text-warning' : 'text-danger'
                          }`}
                          style={{ fontWeight: 700 }}
                        >
                          {diff === null ? '—' : `${diff > 0 ? '+' : ''}${money(diff, config)}`}
                        </td>
                        <td>
                          <Badge tone={item.status === 'open' ? 'info' : syncStatusTone(item.syncStatus)}>
                            {item.status === 'open' ? SHIFT_STATUS_LABELS.open : SHIFT_STATUS_LABELS.closed}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {/* حركة نقدية */}
      <Modal
        open={movementKind !== null}
        onClose={() => {
          if (!movementSaving) setMovementKind(null);
        }}
        title={movementKind === 'in' ? 'إضافة نقدية إلى الدرج' : 'سحب نقدية من الدرج'}
        size="sm"
        footer={
          <div className="modal-actions">
            <Button variant="ghost" onClick={() => setMovementKind(null)} disabled={movementSaving}>
              إلغاء
            </Button>
            <Button onClick={() => void saveMovement()} loading={movementSaving}>
              حفظ الحركة
            </Button>
          </div>
        }
      >
        <div className="modal-stack">
          {movementError ? (
            <div className="pos-error-box" role="alert">
              {movementError}
            </div>
          ) : null}
          <div className="pos-info-box">
            النقدية المتوقعة حالياً في الدرج: <strong>{money(expectedNow, config)}</strong>
          </div>
          <Field label={`المبلغ (${config.currency})`} required>
            <Input
              className="ltr"
              value={movementAmount}
              onChange={(event) => setMovementAmount(event.target.value)}
              inputMode="decimal"
              placeholder="0.00"
              autoFocus
            />
          </Field>
          <Field label="السبب" required>
            <Textarea
              value={movementReason}
              onChange={(event) => setMovementReason(event.target.value)}
              rows={2}
              placeholder={movementKind === 'in' ? 'مثال: عهدة إضافية من الإدارة' : 'مثال: توريد نقدية للخزنة'}
            />
          </Field>
        </div>
      </Modal>

      {/* إغلاق الوردية */}
      <Modal
        open={closeOpen}
        onClose={() => {
          if (!closing) setCloseOpen(false);
        }}
        title="إغلاق الوردية"
        size="sm"
        closeOnOverlay={!closing}
        footer={
          <div className="modal-actions">
            <Button variant="ghost" onClick={() => setCloseOpen(false)} disabled={closing}>
              رجوع
            </Button>
            <Button variant="gold" onClick={() => void submitClose()} loading={closing}>
              تأكيد إغلاق الوردية
            </Button>
          </div>
        }
      >
        <div className="modal-stack">
          {closeError ? (
            <div className="pos-error-box" role="alert">
              {closeError}
            </div>
          ) : null}
          <div className="payment-summary">
            <div className="payment-summary__row">
              <span>العهدة الافتتاحية</span>
              <span>{money(shift.openingFloatMinor, config)}</span>
            </div>
            <div className="payment-summary__row">
              <span>صافي حركة النقدية</span>
              <span>
                {money(shift.cashSalesMinor - shift.cashRefundsMinor + shift.cashInMinor - shift.cashOutMinor, config)}
              </span>
            </div>
            <div className="payment-summary__row payment-summary__row--grand">
              <span>النقدية المتوقعة في الدرج</span>
              <span>{money(expectedNow, config)}</span>
            </div>
          </div>
          <Field label={`النقدية المعدودة فعلياً في الدرج (${config.currency})`} required>
            <Input
              className="ltr"
              value={countedInput}
              onChange={(event) => setCountedInput(event.target.value)}
              inputMode="decimal"
              autoFocus
              style={{ fontSize: 17, fontWeight: 700 }}
            />
          </Field>
          {liveDifference !== null ? (
            <div
              className={`pos-${liveDifference === 0 ? 'success' : 'warn'}-box`}
              style={{ fontWeight: 600 }}
            >
              {liveDifference === 0
                ? 'الدرج متطابق تماماً مع النقدية المتوقعة.'
                : liveDifference > 0
                  ? `زيادة نقدية في الدرج بمقدار ${money(liveDifference, config)} — سيُسجل قيد تسوية للزيادة عند المزامنة.`
                  : `عجز نقدي في الدرج بمقدار ${money(Math.abs(liveDifference), config)} — سيُسجل قيد تسوية للعجز عند المزامنة.`}
            </div>
          ) : null}
          <Field label="ملاحظات الإغلاق (اختياري)">
            <Textarea value={closeNote} onChange={(event) => setCloseNote(event.target.value)} rows={2} />
          </Field>
          <div style={{ fontSize: 11.5, color: 'var(--erp-muted)' }}>
            بعد الإغلاق تُقفل هذه الوردية نهائياً على الجهاز، ولا يمكن إجراء عمليات بيع جديدة إلا بفتح وردية جديدة.
          </div>
        </div>
      </Modal>

      {/* نتيجة الإغلاق */}
      <Modal
        open={closeResult !== null}
        onClose={() => void finishClose()}
        title="تم إغلاق الوردية"
        size="sm"
        footer={
          <div className="modal-actions">
            <Button onClick={() => void finishClose()}>متابعة (فتح وردية جديدة)</Button>
          </div>
        }
      >
        {closeResult ? (
          <div className="modal-stack">
            <div className="summary-tiles">
              <div className="summary-tile">
                <div className="summary-tile__label">النقدية المتوقعة</div>
                <div className="summary-tile__value">
                  {money(closeResult.expectedCashMinor ?? expectedNow, config)}
                </div>
              </div>
              <div className="summary-tile">
                <div className="summary-tile__label">النقدية المعدودة</div>
                <div className="summary-tile__value">
                  {money(closeResult.countedCashMinor ?? 0, config)}
                </div>
              </div>
              <div className="summary-tile">
                <div className="summary-tile__label">الفرق</div>
                <div
                  className={`summary-tile__value ${
                    (closeResult.differenceMinor ?? 0) === 0
                      ? 'text-success'
                      : (closeResult.differenceMinor ?? 0) > 0
                        ? 'text-warning'
                        : 'text-danger'
                  }`}
                >
                  {(closeResult.differenceMinor ?? 0) > 0 ? '+' : ''}
                  {money(closeResult.differenceMinor ?? 0, config)}
                </div>
              </div>
              <div className="summary-tile">
                <div className="summary-tile__label">إجمالي المبيعات</div>
                <div className="summary-tile__value">{money(closeResult.totalSalesMinor, config)}</div>
              </div>
            </div>
            {closeResult.note ? (
              <div className="pos-info-box">
                <strong>ملاحظات الإغلاق:</strong> {closeResult.note}
              </div>
            ) : null}
            <div className="pos-info-box">
              سيُرسل إغلاق الوردية مع الملخص المالي إلى الخادم تلقائياً خلال المزامنة القادمة. أي فرق نقدي يُسجل
              كقيد محاسبي (عجز أو زيادة) بحساب مستقل.
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
