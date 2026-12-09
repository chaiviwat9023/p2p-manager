import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  CheckCircle2,
  FileSpreadsheet,
  Package,
  Settings,
} from 'lucide-react';
import { listNeedsAttentionLines } from './db';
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
  sublabel: string;
  icon: typeof BarChart3;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: 'ภาพรวมและคลังสินค้า',
    items: [
      {
        key: 'dashboard',
        label: 'ภาพรวมยอดขายและต้นทุน',
        sublabel: 'COGS & Analytics',
        icon: BarChart3,
      },
      {
        key: 'catalog',
        label: 'รายการสินค้า',
        sublabel: 'Catalog & Attributes',
        icon: Package,
      },
      {
        key: 'stock',
        label: 'สต็อกสินค้า',
        sublabel: 'Stock & Ledger',
        icon: Boxes,
      },
    ],
  },
  {
    title: 'นำเข้าและตรวจสอบ',
    items: [
      {
        key: 'import',
        label: 'นำเข้าไฟล์ขาย',
        sublabel: 'Shopee / TikTok (.xlsx)',
        icon: FileSpreadsheet,
      },
      {
        key: 'attention',
        label: 'รายการรอตรวจสอบ',
        sublabel: 'Needs Attention & Aliases',
        icon: AlertTriangle,
      },
    ],
  },
  {
    title: 'ระบบ',
    items: [
      {
        key: 'settings',
        label: 'ตั้งค่าและสำรองข้อมูล',
        sublabel: 'Backup (.zip) & Channels',
        icon: Settings,
      },
    ],
  },
];

export function App() {
  const [activePage, setActivePage] = useState<NavKey>('dashboard');
  const [attentionCount, setAttentionCount] = useState<number>(0);
  const [restoreVersion, setRestoreVersion] = useState<number>(0);

  const refreshAttentionCount = useCallback(async () => {
    try {
      const lines = await listNeedsAttentionLines();
      setAttentionCount(lines.length);
    } catch {
      // Keep previous count if database bridge is unavailable (e.g. standalone browser preview)
    }
  }, []);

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

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--wb-bg)] text-[var(--wb-text)]">
      <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--wb-border)] bg-[var(--wb-surface)]">
        {/* Brand Header */}
        <div className="border-b border-[var(--wb-border)] px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--wb-primary)] text-xs font-bold tracking-tight text-white shadow-xs">
              P2P
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold tracking-tight text-[var(--wb-text)]">
                P2P Manager
              </div>
              <div className="truncate text-[11px] text-[var(--wb-text-muted)]">
                ระบบต้นทุนและสต็อกเสื้อผ้า
              </div>
            </div>
          </div>
        </div>

        {/* Grouped Workspace Navigation */}
        <nav
          className="flex-1 space-y-5 overflow-y-auto px-3 py-4"
          aria-label="Main navigation"
        >
          {NAV_GROUPS.map((group) => (
            <div key={group.title}>
              <div className="mb-1.5 px-2.5 text-[11px] font-semibold tracking-wide text-[var(--wb-text-muted)]">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activePage === item.key;
                  const showAttentionBadge =
                    item.key === 'attention' && attentionCount > 0;

                  return (
                    <button
                      key={item.key}
                      type="button"
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => setActivePage(item.key)}
                      className={`group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        isActive
                          ? 'bg-[var(--wb-primary)] text-white shadow-xs'
                          : 'text-slate-700 hover:bg-slate-100/90 hover:text-slate-900'
                      }`}
                    >
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="absolute top-2 bottom-2 left-0 w-1 rounded-r-full bg-[var(--wb-accent)]"
                        />
                      )}
                      <Icon
                        className={`h-4 w-4 shrink-0 transition-colors ${
                          isActive
                            ? 'text-emerald-300'
                            : item.key === 'attention' && attentionCount > 0
                              ? 'text-amber-600'
                              : 'text-slate-400 group-hover:text-slate-600'
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium leading-snug">
                          {item.label}
                        </div>
                        <div
                          className={`truncate text-[10px] leading-tight ${
                            isActive ? 'text-slate-300' : 'text-slate-400'
                          }`}
                        >
                          {item.sublabel}
                        </div>
                      </div>
                      {showAttentionBadge && (
                        <span
                          className={`tabular-nums inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                            isActive
                              ? 'bg-amber-400 text-slate-950'
                              : 'bg-amber-100 text-amber-800 ring-1 ring-inset ring-amber-300'
                          }`}
                        >
                          {attentionCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Bottom Live Attention Status */}
        <div className="border-t border-[var(--wb-border)] p-3 text-xs">
          {attentionCount > 0 ? (
            <button
              type="button"
              onClick={() => setActivePage('attention')}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-amber-200/90 bg-amber-50/90 px-3 py-2 text-left text-amber-900 transition-colors hover:bg-amber-100"
            >
              <span className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                รอตรวจสอบ
              </span>
              <span className="tabular-nums rounded-full bg-amber-200/80 px-2 py-0.5 text-[11px] font-semibold text-amber-950">
                {attentionCount} รายการ
              </span>
            </button>
          ) : (
            <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-slate-600">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                สถานะการจับคู่
              </span>
              <span className="font-semibold text-emerald-700">ครบถ้วน</span>
            </div>
          )}
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-7xl px-6 py-6">
          {activePage === 'dashboard' && (
            <DashboardPage key={`dashboard-${restoreVersion}`} />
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
              onOpenAttention={() => setActivePage('attention')}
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
  );
}

export default App;
