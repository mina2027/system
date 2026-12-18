import type { ReactNode } from 'react';
import { Badge, ErrorState, Spinner } from '@erp/ui';
import { errorMessage } from '../api/client';
import { statusLabel, statusTone } from '../lib/format';

export function LoadingBlock({ label = 'جارٍ التحميل…' }: { label?: string }) {
  return (
    <div className="center-box">
      <Spinner size="lg" />
      <div>{label}</div>
    </div>
  );
}

export function QueryError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return <ErrorState message={errorMessage(error)} onRetry={onRetry} />;
}

/** يعرض حالة الاستعلام: تحميل / خطأ / محتوى */
export function AsyncBlock({
  isLoading,
  error,
  onRetry,
  children,
  compact = false,
}: {
  isLoading: boolean;
  error: unknown;
  onRetry?: () => void;
  children: ReactNode;
  compact?: boolean;
}) {
  if (isLoading) {
    return compact ? (
      <div style={{ padding: 24, textAlign: 'center' }}><Spinner /></div>
    ) : (
      <LoadingBlock />
    );
  }
  if (error) return <QueryError error={error} onRetry={onRetry} />;
  return <>{children}</>;
}

export function StatusBadge({ status, label }: { status?: string | null; label?: string }) {
  return <Badge tone={statusTone(status)}>{label ?? statusLabel(status)}</Badge>;
}

export function ActiveBadge({ active }: { active?: boolean }) {
  return active ? <Badge tone="success">نشط</Badge> : <Badge tone="neutral">غير نشط</Badge>;
}
