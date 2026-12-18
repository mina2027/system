import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button, Spinner, useToast } from '@erp/ui';
import {
  DEFAULT_CONFIG,
  type Cashier,
  type CashierSession,
  type EnrollmentResult,
  type EnrollmentStatus,
  type PosConfig,
  type ShiftView,
  type SyncRunResult,
  type SyncStatusView,
} from '../../shared/types';
import { call, errorMessage, onSyncEvent } from './lib/pos';
import { dateTime } from './lib/format';
import { EnrollmentScreen } from './screens/EnrollmentScreen';
import { LoginScreen } from './screens/LoginScreen';
import { OpenShiftScreen } from './screens/OpenShiftScreen';
import { CheckoutScreen } from './screens/CheckoutScreen';
import { SalesScreen } from './screens/SalesScreen';
import { ReturnsScreen } from './screens/ReturnsScreen';
import { ShiftsScreen } from './screens/ShiftsScreen';
import { ReportsScreen } from './screens/ReportsScreen';
import { SyncScreen } from './screens/SyncScreen';
import { GrantsScreen } from './screens/GrantsScreen';
import { SettingsScreen, type SettingsPayload } from './screens/SettingsScreen';

type TabKey = 'pos' | 'sales' | 'returns' | 'shifts' | 'reports' | 'sync' | 'grants' | 'settings';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'pos', label: 'نقطة البيع' },
  { key: 'sales', label: 'المبيعات' },
  { key: 'returns', label: 'المرتجعات' },
  { key: 'shifts', label: 'الوردية' },
  { key: 'reports', label: 'التقارير' },
  { key: 'sync', label: 'المزامنة' },
  { key: 'grants', label: 'المخصصات' },
  { key: 'settings', label: 'الإعدادات' },
];

function isSyncStatusView(value: unknown): value is SyncStatusView {
  return Boolean(value && typeof value === 'object' && 'pendingCount' in (value as Record<string, unknown>));
}

export function App() {
  const toast = useToast();

  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [enrollment, setEnrollment] = useState<EnrollmentStatus | null>(null);
  const [session, setSession] = useState<CashierSession | null>(null);
  const [shift, setShift] = useState<ShiftView | null>(null);
  const [config, setConfig] = useState<PosConfig | null>(null);
  const [device, setDevice] = useState<EnrollmentStatus['device'] | undefined>(undefined);
  const [syncStatus, setSyncStatus] = useState<SyncStatusView | null>(null);
  const [cashiers, setCashiers] = useState<Cashier[]>([]);
  const [cashiersLoading, setCashiersLoading] = useState(false);
  const [tab, setTab] = useState<TabKey>('pos');
  const [dataVersion, setDataVersion] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const loadCashiers = useCallback(async () => {
    setCashiersLoading(true);
    try {
      const list = await call<Cashier[]>('auth.cashiers');
      setCashiers(list);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setCashiersLoading(false);
    }
  }, [toast]);

  const loadSessionState = useCallback(async () => {
    const [currentSession, openShift, settings, status] = await Promise.all([
      call<CashierSession | null>('auth.current'),
      call<ShiftView | null>('shifts.current'),
      call<SettingsPayload>('settings.get'),
      call<SyncStatusView>('sync.status'),
    ]);
    setSession(currentSession);
    setShift(openShift);
    setDevice(settings.device ?? undefined);
    setConfig(settings.config);
    setSyncStatus(status);
  }, []);

  const boot = useCallback(
    async (showSpinner = true) => {
      if (showSpinner) setBooting(true);
      setBootError(null);
      try {
        const status = await call<EnrollmentStatus>('enrollment.status');
        setEnrollment(status);
        if (status.enrolled) {
          await loadSessionState();
          void loadCashiers();
        } else {
          setSession(null);
          setShift(null);
          setCashiers([]);
          setConfig(DEFAULT_CONFIG);
        }
      } catch (error) {
        setBootError(errorMessage(error));
      } finally {
        setBooting(false);
      }
    },
    [loadCashiers, loadSessionState],
  );

  useEffect(() => {
    void boot();
  }, [boot]);

  // الاستماع لأحداث المزامنة من العملية الرئيسية
  useEffect(() => {
    if (!enrollment?.enrolled) return undefined;
    if (typeof window === 'undefined' || !window.pos?.onSyncEvent) return undefined;
    const unsubscribe = onSyncEvent((event) => {
      if (event.type === 'sync-status') {
        if (isSyncStatusView(event.data)) setSyncStatus(event.data);
        setDataVersion((value) => value + 1);
      } else if (event.type === 'catalog-updated' || event.type === 'grants-updated') {
        setDataVersion((value) => value + 1);
        void call<SyncStatusView>('sync.status')
          .then(setSyncStatus)
          .catch(() => undefined);
      }
    });
    return unsubscribe;
  }, [enrollment?.enrolled]);

  const refreshShiftAndStatus = useCallback(async () => {
    try {
      const [openShift, status] = await Promise.all([
        call<ShiftView | null>('shifts.current'),
        call<SyncStatusView>('sync.status'),
      ]);
      setShift(openShift);
      setSyncStatus(status);
      setDataVersion((value) => value + 1);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }, [toast]);

  const handleEnrolled = async (_result: EnrollmentResult): Promise<void> => {
    await boot(false);
    toast.success('تم تسجيل الجهاز بنجاح؛ يمكنك الآن تسجيل دخول الكاشير');
  };

  const handleLogin = (newSession: CashierSession): void => {
    setSession(newSession);
    setTab('pos');
    void (async () => {
      try {
        const [openShift, status] = await Promise.all([
          call<ShiftView | null>('shifts.current'),
          call<SyncStatusView>('sync.status'),
        ]);
        setShift(openShift);
        setSyncStatus(status);
        setDataVersion((value) => value + 1);
      } catch (error) {
        toast.error(errorMessage(error));
      }
    })();
  };

  const handleOpenedShift = (opened: ShiftView): void => {
    setShift(opened);
    setTab('pos');
    setDataVersion((value) => value + 1);
    toast.success('تم فتح الوردية؛ يمكنك بدء البيع الآن');
  };

  const handleLogout = async (): Promise<void> => {
    try {
      await call('auth.logout');
    } catch {
      // تجاهل أخطاء الخروج المحلي
    }
    setSession(null);
    setShift(null);
    setTab('pos');
    try {
      const status = await call<SyncStatusView>('sync.status');
      setSyncStatus(status);
      const enr = await call<EnrollmentStatus>('enrollment.status');
      setEnrollment(enr);
    } catch {
      // تجاهل
    }
  };

  const runSyncFromHeader = async (): Promise<void> => {
    if (syncing) return;
    setSyncing(true);
    try {
      const response = await call<{ result: SyncRunResult; status: SyncStatusView }>('sync.run');
      setSyncStatus(response.status);
      setDataVersion((value) => value + 1);
      if (response.result.ok) {
        toast.success(
          `تمت المزامنة: ${response.result.processed} عملية مُرحّلة${response.result.conflicts > 0 ? ` · ${response.result.conflicts} تعارض` : ''}${response.result.failed > 0 ? ` · ${response.result.failed} فشل` : ''}`,
        );
      } else {
        toast.error(response.result.message || 'تعذرت المزامنة مع الخادم');
      }
      if (!response.result.ok || response.result.conflicts > 0) setTab('sync');
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSyncing(false);
    }
  };

  if (booting) {
    return (
      <div className="pos-center-screen">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <Spinner size="lg" />
          <div style={{ fontWeight: 700 }}>جارٍ تجهيز نقطة البيع…</div>
          <div className="erp-muted" style={{ fontSize: 12 }}>
            يتم فتح قاعدة البيانات المحلية والتحقق من التسجيل
          </div>
        </div>
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="pos-center-screen">
        <div className="pos-auth-card">
          <div className="pos-brand">
            <div className="pos-brand__mark">ن</div>
            <div>
              <div className="pos-brand__title">نقطة البيع</div>
              <div className="pos-brand__subtitle">تعذر تشغيل التطبيق</div>
            </div>
          </div>
          <div className="pos-error-box" role="alert" style={{ marginTop: 16 }}>
            {bootError}
          </div>
          <div style={{ marginTop: 14 }}>
            <Button block onClick={() => void boot()} loading={booting}>
              إعادة المحاولة
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!enrollment?.enrolled) {
    return <EnrollmentScreen onEnrolled={handleEnrolled} />;
  }

  const activeConfig = config ?? DEFAULT_CONFIG;

  if (!session) {
    return (
      <LoginScreen
        cashiers={cashiers}
        loading={cashiersLoading}
        device={enrollment.device}
        companyName={activeConfig.companyName}
        onRefresh={loadCashiers}
        onLogin={handleLogin}
      />
    );
  }

  if (!shift) {
    return (
      <OpenShiftScreen
        session={session}
        config={activeConfig}
        device={enrollment.device}
        onOpened={handleOpenedShift}
        onLogout={() => void handleLogout()}
      />
    );
  }

  const online = Boolean(syncStatus?.online);
  const pendingTotal = syncStatus ? syncStatus.pendingCount + syncStatus.failedCount : 0;
  const conflictCount = syncStatus?.conflictCount ?? 0;
  const pendingAck = syncStatus?.pendingAckGrantCount ?? 0;

  return (
    <div className="pos-shell">
      <header className="pos-header">
        <div className="pos-brand">
          <div className="pos-brand__mark">ن</div>
          <div>
            <div className="pos-brand__title">{activeConfig.companyName}</div>
            <div className="pos-brand__subtitle">
              {device ? `${device.branchName || 'الفرع'} · ${device.name}` : 'نقطة البيع'}
            </div>
          </div>
        </div>

        <div className="pos-header__meta">
          <span className="pos-chip" title={syncStatus?.lastSyncError ?? undefined}>
            <span className={`pos-dot ${online ? 'pos-dot--online' : 'pos-dot--offline'}`} />
            {online ? 'متصل بالخادم' : 'يعمل دون اتصال'}
          </span>
          <span className="pos-chip">الكاشير: {session.cashier.fullName}</span>
          <span className="pos-chip">الوردية: {dateTime(shift.openedAt, activeConfig)}</span>
          {pendingTotal > 0 ? (
            <span className="pos-chip pos-chip--warn">بانتظار الإرسال: {pendingTotal}</span>
          ) : (
            <span className="pos-chip pos-chip--gold">كل العمليات مُزامنة</span>
          )}
          {conflictCount > 0 ? (
            <span className="pos-chip pos-chip--danger">تعارضات: {conflictCount}</span>
          ) : null}
        </div>

        <div className="pos-header__spacer" />

        <div className="pos-header__actions">
          <button
            type="button"
            className="pos-header__btn pos-header__btn--gold"
            onClick={() => void runSyncFromHeader()}
            disabled={syncing || Boolean(syncStatus?.running)}
          >
            {syncing || syncStatus?.running ? 'جارٍ المزامنة…' : 'مزامنة الآن'}
          </button>
          <button type="button" className="pos-header__btn" onClick={() => void handleLogout()}>
            خروج
          </button>
        </div>
      </header>

      <nav className="pos-tabs" role="tablist" aria-label="أقسام نقطة البيع">
        {TABS.map((item) => {
          let badge: ReactNode = null;
          if (item.key === 'sync' && conflictCount > 0) {
            badge = <span className="pos-tab__count">{conflictCount}</span>;
          } else if (item.key === 'sync' && pendingTotal > 0) {
            badge = <span className="pos-tab__count pos-tab__count--muted">{pendingTotal}</span>;
          } else if (item.key === 'grants' && pendingAck > 0) {
            badge = <span className="pos-tab__count pos-tab__count--muted">{pendingAck}</span>;
          } else if (item.key === 'grants') {
            badge =
              syncStatus && syncStatus.usableGrantCount > 0 ? (
                <span className="erp-badge erp-badge--success" style={{ fontSize: 10.5 }}>
                  {syncStatus.usableGrantCount}
                </span>
              ) : null;
          }
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              className={`pos-tab${tab === item.key ? ' pos-tab--active' : ''}`}
              onClick={() => setTab(item.key)}
            >
              {item.label}
              {badge}
            </button>
          );
        })}
      </nav>

      <main className="pos-main">
        {/* شاشة البيع تبقى محمّلة دائماً للحفاظ على السلة عند التنقل بين الأقسام */}
        <div style={{ display: tab === 'pos' ? 'block' : 'none' }}>
          <CheckoutScreen config={activeConfig} dataVersion={dataVersion} active={tab === 'pos'} />
        </div>

        {tab === 'sales' ? <SalesScreen config={activeConfig} dataVersion={dataVersion} /> : null}
        {tab === 'returns' ? <ReturnsScreen config={activeConfig} dataVersion={dataVersion} /> : null}
        {tab === 'shifts' ? (
          <ShiftsScreen
            config={activeConfig}
            shift={shift}
            dataVersion={dataVersion}
            onShiftChanged={refreshShiftAndStatus}
          />
        ) : null}
        {tab === 'reports' ? <ReportsScreen config={activeConfig} dataVersion={dataVersion} /> : null}
        {tab === 'sync' ? (
          <SyncScreen
            config={activeConfig}
            dataVersion={dataVersion}
            onChanged={() => setDataVersion((value) => value + 1)}
          />
        ) : null}
        {tab === 'grants' ? <GrantsScreen config={activeConfig} dataVersion={dataVersion} /> : null}
        {tab === 'settings' ? (
          <SettingsScreen
            session={session}
            config={activeConfig}
            dataVersion={dataVersion}
            onConfigChanged={(next) => {
              setConfig(next);
              setDataVersion((value) => value + 1);
            }}
            onLogout={handleLogout}
          />
        ) : null}
      </main>
    </div>
  );
}
