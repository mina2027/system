import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// Button
// ---------------------------------------------------------------------------

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'gold';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
  block?: boolean;
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  block = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn('erp-btn', `erp-btn--${variant}`, `erp-btn--${size}`, block && 'erp-btn--block', className)}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <span className="erp-spinner erp-spinner--sm" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  children,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button type="button" className={cn('erp-icon-btn', className)} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Form controls
// ---------------------------------------------------------------------------

export function Field({
  label,
  error,
  hint,
  required,
  htmlFor,
  children,
  className,
}: {
  label?: ReactNode;
  error?: string;
  hint?: ReactNode;
  required?: boolean;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('erp-field', error && 'erp-field--error', className)}>
      {label ? (
        <label className="erp-field__label" htmlFor={htmlFor}>
          {label}
          {required ? <span className="erp-field__required"> *</span> : null}
        </label>
      ) : null}
      {children}
      {error ? <div className="erp-field__error" role="alert">{error}</div> : null}
      {!error && hint ? <div className="erp-field__hint">{hint}</div> : null}
    </div>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, invalid, ...rest },
  ref,
) {
  return <input ref={ref} className={cn('erp-input', invalid && 'erp-input--invalid', className)} {...rest} />;
});

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...rest }, ref) {
    return <textarea ref={ref} className={cn('erp-textarea', className)} rows={3} {...rest} />;
  },
);

export interface SelectOption {
  value: string;
  label: string;
}

export const Select = React.forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement> & { options: SelectOption[]; placeholder?: string }
>(function Select({ options, placeholder, className, ...rest }, ref) {
  return (
    <select ref={ref} className={cn('erp-select', className)} {...rest}>
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
});

export function Checkbox({
  label,
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className={cn('erp-checkbox', className)}>
      <input type="checkbox" {...rest} />
      <span>{label}</span>
    </label>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder = 'بحث…',
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <div className={cn('erp-search', className)}>
      <span className="erp-search__icon" aria-hidden="true">
        ⌕
      </span>
      <input
        className="erp-search__input"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        type="search"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Layout primitives
// ---------------------------------------------------------------------------

export function Card({
  children,
  className,
  title,
  actions,
  padded = true,
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  actions?: ReactNode;
  padded?: boolean;
}) {
  return (
    <section className={cn('erp-card', className)}>
      {title || actions ? (
        <header className="erp-card__header">
          <h3 className="erp-card__title">{title}</h3>
          {actions ? <div className="erp-card__actions">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cn('erp-card__body', !padded && 'erp-card__body--flush')}>{children}</div>
    </section>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="erp-page-header">
      <div>
        <h1 className="erp-page-header__title">{title}</h1>
        {subtitle ? <p className="erp-page-header__subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="erp-page-header__actions">{actions}</div> : null}
    </header>
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'gold';
}) {
  return <span className={cn('erp-badge', `erp-badge--${tone}`)}>{children}</span>;
}

export function Spinner({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  return <span className={cn('erp-spinner', `erp-spinner--${size}`)} aria-label="جارٍ التحميل" />;
}

export function EmptyState({
  title = 'لا توجد بيانات لعرضها',
  description,
  action,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="erp-empty">
      <div className="erp-empty__mark" aria-hidden="true">◇</div>
      <div className="erp-empty__title">{title}</div>
      {description ? <div className="erp-empty__desc">{description}</div> : null}
      {action ? <div className="erp-empty__action">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="erp-error-state" role="alert">
      <div className="erp-error-state__title">{message}</div>
      {onRetry ? (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          إعادة المحاولة
        </Button>
      ) : null}
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
  tone = 'default',
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'default' | 'success' | 'warning' | 'danger';
}) {
  return (
    <div className={cn('erp-stat', `erp-stat--${tone}`)}>
      <div className="erp-stat__label">{label}</div>
      <div className="erp-stat__value">{value}</div>
      {hint ? <div className="erp-stat__hint">{hint}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  size = 'md',
  closeOnOverlay = true,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  closeOnOverlay?: boolean;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const timer = window.setTimeout(() => {
      const focusable = panelRef.current?.querySelector<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      focusable?.focus();
    }, 30);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.clearTimeout(timer);
      previous?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="erp-modal-overlay"
      onMouseDown={(event) => {
        if (closeOnOverlay && event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={cn('erp-modal', `erp-modal--${size}`)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="erp-modal__header">
          <h2 id={titleId} className="erp-modal__title">{title}</h2>
          <button type="button" className="erp-modal__close" onClick={onClose} aria-label="إغلاق">
            ×
          </button>
        </header>
        <div className="erp-modal__body">{children}</div>
        {footer ? <footer className="erp-modal__footer">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// DataTable
// ---------------------------------------------------------------------------

export interface DataTableColumn<T> {
  key: string;
  header: ReactNode;
  render?: (row: T) => ReactNode;
  width?: string;
  align?: 'start' | 'center' | 'end';
  className?: string;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  empty,
  onRowClick,
  footer,
  dense = false,
}: {
  columns: DataTableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  empty?: ReactNode;
  onRowClick?: (row: T) => void;
  footer?: ReactNode;
  dense?: boolean;
}) {
  return (
    <div className="erp-table-wrap">
      <table className={cn('erp-table', dense && 'erp-table--dense')}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                style={{ width: column.width }}
                className={cn(column.align && `erp-align-${column.align}`, column.className)}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: 6 }).map((_, rowIndex) => (
                <tr key={`skeleton-${rowIndex}`} className="erp-table__skeleton-row">
                  {columns.map((column) => (
                    <td key={column.key}>
                      <span className="erp-skeleton" />
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((row) => (
                <tr
                  key={rowKey(row)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={onRowClick ? 'erp-table__row--clickable' : undefined}
                >
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      className={cn(column.align && `erp-align-${column.align}`, column.className)}
                    >
                      {column.render ? column.render(row) : ((row as Record<string, unknown>)[column.key] as ReactNode)}
                    </td>
                  ))}
                </tr>
              ))}
          {!loading && rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="erp-table__empty-cell">
                {empty ?? <EmptyState />}
              </td>
            </tr>
          ) : null}
        </tbody>
        {footer ? <tfoot>{footer}</tfoot> : null}
      </table>
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);
  return (
    <div className="erp-pagination">
      <span className="erp-pagination__info">
        عرض {start}–{end} من {total}
      </span>
      <div className="erp-pagination__controls">
        <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onChange(page - 1)}>
          السابق
        </Button>
        <span className="erp-pagination__page">
          صفحة {page} من {pages}
        </span>
        <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => onChange(page + 1)}>
          التالي
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

export function Tabs({
  items,
  active,
  onChange,
}: {
  items: Array<{ key: string; label: ReactNode; badge?: ReactNode }>;
  active: string;
  onChange: (key: string) => void;
}) {
  return (
    <div className="erp-tabs" role="tablist">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="tab"
          aria-selected={active === item.key}
          className={cn('erp-tab', active === item.key && 'erp-tab--active')}
          onClick={() => onChange(item.key)}
        >
          {item.label}
          {item.badge !== undefined ? <span className="erp-tab__badge">{item.badge}</span> : null}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

type ToastTone = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  show: (message: string, tone?: ToastTone) => void;
  success: (message: string) => void;
  error: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const counter = useRef(0);

  const remove = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const show = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      counter.current += 1;
      const id = counter.current;
      setItems((current) => [...current.slice(-4), { id, message, tone }]);
      window.setTimeout(() => remove(id), 4500);
    },
    [remove],
  );

  const value = useMemo<ToastContextValue>(
    () => ({
      show,
      success: (message) => show(message, 'success'),
      error: (message) => show(message, 'error'),
    }),
    [show],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {createPortal(
        <div className="erp-toasts" aria-live="polite" aria-atomic="false">
          {items.map((item) => (
            <div key={item.id} className={cn('erp-toast', `erp-toast--${item.tone}`)}>
              <span>{item.message}</span>
              <button type="button" onClick={() => remove(item.id)} aria-label="إغلاق">
                ×
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used within ToastProvider');
  return context;
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export function SectionTitle({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="erp-section-title">
      <h2>{children}</h2>
      {extra}
    </div>
  );
}

export function KeyValue({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="erp-kv">
      <span className="erp-kv__label">{label}</span>
      <span className="erp-kv__value">{children}</span>
    </div>
  );
}

export function Money({ value, currency = 'ج.م' }: { value: string; currency?: string }) {
  return (
    <span className="erp-money" dir="ltr">
      {value} <span className="erp-money__currency">{currency}</span>
    </span>
  );
}
