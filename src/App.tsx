import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  FileSpreadsheet,
  Menu,
  Package,
  RefreshCw,
  Settings,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import {
  getMe,
  isApiClientError,
  isSessionExpiredError,
  listNeedsAttention,
  onSessionExpired,
  type AuthUser,
} from './api/client';
import { AttentionPage } from './ui/pages/AttentionPage';
import { CatalogPage } from './ui/pages/CatalogPage';
import { DashboardPage } from './ui/pages/DashboardPage';
import { ImportPage } from './ui/pages/ImportPage';
import { SettingsBackupPage } from './ui/pages/SettingsBackupPage';
import { StockPage } from './ui/pages/StockPage';

type NavKey =
  | 'dashboard'
  | 'catalog'
  | 'stock'
  | 'import'
  | 'attention'
  | 'settings';

interface NavItem {
  key: NavKey;
  label: string;
  shortLabel: string;
  icon: typeof BarChart3;
}

type AuthState =
  | { kind: 'loading' }
  | { kind: 'authenticated'; user: AuthUser }
  | { kind: 'forbidden'; message: string }
  | { kind: 'error'; message: string };

const NAV_ITEMS: readonly NavItem[] = [
  {
    key: 'dashboard',
    label: 'ภาพรวมยอดขายและต้นทุน',
    shortLabel: 'ภาพรวม',
    icon: BarChart3,
  },
  {
    key: 'catalog',
    label: 'รายการสินค้า',
    shortLabel: 'สินค้า',
    icon: Package,
  },
  {
    key: 'stock',
    label: 'สต็อกสินค้า',
    shortLabel: 'สต็อก',
    icon: Boxes,
  },
  {
    key: 'import',
    label: 'นำเข้าไฟล์ขาย',
    shortLabel: 'นำเข้า',
    icon: FileSpreadsheet,
  },
  {
    key: 'attention',
    label: 'รายการรอตรวจสอบ',
    shortLabel: 'รอตรวจ',
    icon: AlertTriangle,
  },
  {
    key: 'settings',
    label: 'ตั้งค่าและสำรองข้อมูล',
    shortLabel: 'ตั้งค่า',
    icon: Settings,
  },
];

const MOBILE_QUICK_TABS: readonly NavItem[] = [
  NAV_ITEMS[0], // dashboard
  NAV_ITEMS[2], // stock
  NAV_ITEMS[1], // catalog
  NAV_ITEMS[4], // attention
];

function formatRoleLabel(role: AuthUser['role']): string {
  return role === 'owner' ? 'เจ้าของร้าน' : 'พนักงาน';
}

export function App() {
  const [activePage, setActivePage] = useState<NavKey>('dashboard');
  const [attentionCount, setAttentionCount] = useState<number>(0);
  const [restoreVersion, setRestoreVersion] = useState<number>(0);
  const [authState, setAuthState] = useState<AuthState>({ kind: 'loading' });
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<
    string | null
  >(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);

  const loadCurrentUser = useCallback(async () => {
    setAuthState({ kind: 'loading' });
    try {
      const user = await getMe();
      setAuthState({ kind: 'authenticated', user });
    } catch (err) {
      if (isSessionExpiredError(err)) {
        setSessionExpiredMessage(err.message);
        setAuthState({ kind: 'error', message: err.message });
        return;
      }
      if (isApiClientError(err) && err.status === 403) {
        setAuthState({ kind: 'forbidden', message: err.message });
        return;
      }
      setAuthState({
        kind: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'ไม่สามารถเชื่อมต่อระบบยืนยันตัวตนได้',
      });
    }
  }, []);

  useEffect(() => {
    void loadCurrentUser();
  }, [loadCurrentUser]);

  useEffect(() => {
    return onSessionExpired((err) => {
      setSessionExpiredMessage(err.message);
    });
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen]);

  const refreshAttentionCount = useCallback(async () => {
    if (authState.kind !== 'authenticated' || sessionExpiredMessage !== null) {
      return;
    }
    try {
      const lines = await listNeedsAttention();
      setAttentionCount(lines.length);
    } catch {
      // Keep previous count if request fails transiently
    }
  }, [authState.kind, sessionExpiredMessage]);

  useEffect(() => {
    void refreshAttentionCount();
  }, [activePage, restoreVersion, refreshAttentionCount]);

  const handleDataChanged = useCallback(() => {
    void refreshAttentionCount();
  }, [refreshAttentionCount]);

  const handleRestored = useCallback(() => {
    setRestoreVersion((prev) => prev + 1);
    void refreshAttentionCount();
  }, [refreshAttentionCount]);

  const handleSelectPage = useCallback((key: NavKey) => {
    setActivePage(key);
    setMobileMenuOpen(false);
  }, []);

  const handleReloadToSignIn = useCallback(() => {
    window.location.reload();
  }, []);

  const activeNavItem =
    NAV_ITEMS.find((item) => item.key === activePage) ?? NAV_ITEMS[0];

  const renderSessionExpiredBanner = () =>
    sessionExpiredMessage ? (
      <div
        role="alert"
        className="border-b border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 shadow-2xs"
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <span className="font-semibold">เซสชันหมดอายุ: </span>
              <span className="text-amber-900">
                กรุณาโหลดหน้านี้ใหม่เพื่อเข้าสู่ระบบอีกครั้ง
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleReloadToSignIn}
            className="wb-btn-primary shrink-0 px-3 py-1.5 text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            โหลดหน้าใหม่เพื่อเข้าสู่ระบบ
          </button>
        </div>
      </div>
    ) : null;

  if (authState.kind === 'loading') {
    return (
      <div className="flex min-h-screen flex-col bg-[var(--wb-bg)] text-[var(--wb-text)]">
        {renderSessionExpiredBanner()}
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-sm font-bold tracking-tight text-white shadow-xs">
              P2P
            </div>
            <div className="text-sm font-medium text-slate-600">
              กำลังตรวจสอบสิทธิ์การเข้าใช้งาน...
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (authState.kind === 'forbidden') {
    return (
      <div className="flex min-h-screen flex-col bg-[var(--wb-bg)] text-[var(--wb-text)]">
        {renderSessionExpiredBanner()}
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-xs">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-lg font-semibold text-slate-950">
              ไม่มีสิทธิ์เข้าใช้งาน
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              บัญชีของคุณยังไม่ได้รับการเปิดใช้งานในระบบ P2P Manager
              หรือถูกปิดการใช้งานแล้ว กรุณาติดต่อเจ้าของร้านเพื่อเปิดสิทธิ์
            </p>
            {authState.message && (
              <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
                {authState.message}
              </p>
            )}
            <div className="mt-5 flex justify-center">
              <button
                type="button"
                onClick={handleReloadToSignIn}
                className="wb-btn-secondary"
              >
                <RefreshCw className="h-4 w-4" />
                ลองใหม่อีกครั้ง
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (authState.kind === 'error') {
    return (
      <div className="flex min-h-screen flex-col bg-[var(--wb-bg)] text-[var(--wb-text)]">
        {renderSessionExpiredBanner()}
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xs">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-50 text-amber-600">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-lg font-semibold text-slate-950">
              {sessionExpiredMessage
                ? 'เซสชันหมดอายุ'
                : 'ไม่สามารถเชื่อมต่อระบบได้'}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              {authState.message}
            </p>
            <div className="mt-5 flex justify-center gap-2.5">
              {sessionExpiredMessage ? (
                <button
                  type="button"
                  onClick={handleReloadToSignIn}
                  className="wb-btn-primary"
                >
                  <RefreshCw className="h-4 w-4" />
                  โหลดหน้าใหม่เพื่อเข้าสู่ระบบ
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void loadCurrentUser()}
                  className="wb-btn-primary"
                >
                  <RefreshCw className="h-4 w-4" />
                  ลองเชื่อมต่อใหม่
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const currentUser = authState.user;

  const renderNavItems = () => (
    <div className="space-y-1">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const isActive = activePage === item.key;
        const showAttentionBadge =
          item.key === 'attention' && attentionCount > 0;

        return (
          <button
            key={item.key}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            onClick={() => handleSelectPage(item.key)}
            className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-medium transition-all duration-150 ease-out active:scale-[0.98] ${
              isActive
                ? 'bg-teal-50 text-teal-900'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-950'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Icon
                className={`h-4 w-4 shrink-0 transition-colors ${
                  isActive
                    ? 'text-teal-700'
                    : showAttentionBadge
                      ? 'text-amber-600'
                      : 'text-slate-400'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </span>
            {showAttentionBadge && (
              <span className="tabular-nums inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-amber-800">
                {attentionCount}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  const renderUserFooter = () => (
    <div
      className="border-t border-slate-100 px-4 py-3"
      title={`${currentUser.display_name} (${currentUser.email})`}
    >
      <div className="truncate text-xs font-medium text-slate-900">
        {currentUser.display_name}
      </div>
      <div className="truncate text-[11px] text-slate-500">
        {formatRoleLabel(currentUser.role)}
      </div>
    </div>
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--wb-bg)] text-[var(--wb-text)]">
      {renderSessionExpiredBanner()}

      {/* Mobile Top Header (< md) */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-3.5 md:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="เปิดเมนูนำทาง"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-700 transition hover:bg-slate-100"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-teal-700 text-[11px] font-bold tracking-tight text-white">
              P2P
            </div>
            <span className="truncate text-sm font-semibold text-slate-950">
              {activeNavItem.shortLabel}
            </span>
          </div>
        </div>

        <div
          className="inline-flex max-w-[140px] shrink-0 items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700"
          title={`${currentUser.display_name} (${currentUser.email})`}
        >
          <User className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <span className="truncate">{currentUser.display_name}</span>
        </div>
      </header>

      {/* Mobile Slide-Over Navigation Drawer (< md) */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="เมนูนำทาง"
        >
          <div
            className="fixed inset-0 bg-slate-950/35 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 flex h-full w-64 max-w-[85vw] flex-col bg-white shadow-xl">
            <div className="flex h-14 items-center justify-between border-b border-slate-100 px-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-teal-700 text-xs font-bold tracking-tight text-white">
                  P2P
                </div>
                <span className="text-sm font-semibold text-slate-950">
                  P2P Manager
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="ปิดเมนู"
                className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <nav
              className="flex-1 overflow-y-auto px-3 py-4"
              aria-label="Mobile navigation"
            >
              {renderNavItems()}
            </nav>

            {renderUserFooter()}
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop Light Rail (>= md) */}
        <aside className="hidden w-56 shrink-0 flex-col border-r border-slate-200/80 bg-white md:flex">
          <div className="flex h-15 items-center gap-2.5 px-4">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-teal-700 text-xs font-bold tracking-tight text-white">
              P2P
            </div>
            <span className="truncate text-sm font-semibold tracking-tight text-slate-950">
              P2P Manager
            </span>
          </div>

          <nav
            className="flex-1 overflow-y-auto px-3 py-3"
            aria-label="Main navigation"
          >
            {renderNavItems()}
          </nav>

          {renderUserFooter()}
        </aside>

        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-6xl px-4 py-5 pb-20 md:px-7 md:py-6 md:pb-8">
            {activePage === 'dashboard' && (
              <DashboardPage
                key={`dashboard-${restoreVersion}`}
                onOpenAttention={() => handleSelectPage('attention')}
              />
            )}
            {activePage === 'catalog' && (
              <CatalogPage
                key={`catalog-${restoreVersion}`}
                onDataChanged={handleDataChanged}
              />
            )}
            {activePage === 'stock' && (
              <StockPage
                key={`stock-${restoreVersion}`}
                onDataChanged={handleDataChanged}
              />
            )}
            {activePage === 'import' && (
              <ImportPage
                key={`import-${restoreVersion}`}
                onImported={handleDataChanged}
                onOpenAttention={() => handleSelectPage('attention')}
              />
            )}
            {activePage === 'attention' && (
              <AttentionPage
                key={`attention-${restoreVersion}`}
                onResolved={handleDataChanged}
              />
            )}
            {activePage === 'settings' && (
              <SettingsBackupPage
                key={`settings-${restoreVersion}`}
                onRestored={handleRestored}
              />
            )}
          </div>
        </main>
      </div>

      {/* Mobile Bottom Quick Tabs (< md) */}
      <nav
        aria-label="Quick navigation"
        className="fixed right-0 bottom-0 left-0 z-30 grid grid-cols-5 border-t border-slate-200/80 bg-white/95 backdrop-blur-xs md:hidden"
      >
        {MOBILE_QUICK_TABS.map((item) => {
          const Icon = item.icon;
          const isActive = activePage === item.key;
          const showBadge = item.key === 'attention' && attentionCount > 0;
          return (
            <button
              key={item.key}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => handleSelectPage(item.key)}
              className={`relative flex flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-medium transition-colors ${
                isActive ? 'text-teal-700' : 'text-slate-500'
              }`}
            >
              <div className="relative">
                <Icon className="h-4 w-4" />
                {showBadge && (
                  <span className="tabular-nums absolute -top-1.5 -right-2.5 inline-flex min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-white">
                    {attentionCount > 99 ? '99+' : attentionCount}
                  </span>
                )}
              </div>
              <span className="truncate">{item.shortLabel}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-medium transition-colors ${
            activePage === 'import' || activePage === 'settings'
              ? 'text-teal-700'
              : 'text-slate-500'
          }`}
        >
          <Menu className="h-4 w-4" />
          <span>เพิ่มเติม</span>
        </button>
      </nav>
    </div>
  );
}

export default App;
