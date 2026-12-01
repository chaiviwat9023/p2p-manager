import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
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

const NAV_ITEMS: NavItem[] = [
  {
    key: 'dashboard',
    label: 'ภาพรวมยอดขายและต้นทุน',
    sublabel: 'COGS & Estimated Revenue',
    icon: BarChart3,
  },
  {
    key: 'catalog',
    label: 'รายการสินค้าและรูปภาพ',
    sublabel: 'Products & Stock SKUs',
    icon: Package,
  },
  {
    key: 'stock',
    label: 'สต็อกและความเคลื่อนไหว',
    sublabel: 'Current Stock & Ledger',
    icon: Boxes,
  },
  {
    key: 'import',
    label: 'นำเข้าไฟล์ Shopee / TikTok',
    sublabel: 'Import Batches (.xlsx)',
    icon: FileSpreadsheet,
  },
  {
    key: 'attention',
    label: 'รายการรอตรวจสอบ',
    sublabel: 'Needs Attention Queue',
    icon: AlertTriangle,
  },
  {
    key: 'settings',
    label: 'สำรองข้อมูลและการตั้งค่า',
    sublabel: 'Backup, Reference & Aliases',
    icon: Settings,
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
    <div className="flex h-screen w-screen overflow-hidden bg-stone-50 text-slate-900">
      <aside className="flex w-72 shrink-0 flex-col border-r border-stone-200 bg-white">
        <div className="border-b border-stone-200 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-sm font-bold text-white">
              P2P
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold tracking-tight text-slate-900">
                P2P Manager
              </div>
              <div className="truncate text-xs text-slate-500">
                ระบบต้นทุนและสต็อกเสื้อผ้า
              </div>
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-3" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.key;
            const showAttentionBadge =
              item.key === 'attention' && attentionCount > 0;

            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActivePage(item.key)}
                className={`group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition ${
                  isActive
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-700 hover:bg-stone-100 hover:text-slate-900'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isActive
                      ? 'text-white'
                      : item.key === 'attention' && attentionCount > 0
                        ? 'text-amber-600'
                        : 'text-slate-400 group-hover:text-slate-600'
                  }`}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium leading-snug">
                    {item.label}
                  </div>
                  <div
                    className={`truncate text-[11px] ${
                      isActive ? 'text-slate-300' : 'text-slate-400'
                    }`}
                  >
                    {item.sublabel}
                  </div>
                </div>
                {showAttentionBadge && (
                  <span
                    className={`tabular-nums inline-flex min-w-6 items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-semibold ${
                      isActive
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-amber-100 text-amber-800 ring-1 ring-amber-300'
                    }`}
                  >
                    {attentionCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-stone-200 px-4 py-3 text-xs text-slate-500">
          {attentionCount > 0 ? (
            <button
              type="button"
              onClick={() => setActivePage('attention')}
              className="flex w-full items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-left text-amber-900 transition hover:bg-amber-100"
            >
              <span className="font-medium">รอตรวจสอบ</span>
              <span className="tabular-nums font-semibold">
                {attentionCount} รายการ
              </span>
            </button>
          ) : (
            <div className="flex items-center justify-between px-1">
              <span>สถานะการจับคู่</span>
              <span className="font-medium text-emerald-700">ครบถ้วน</span>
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
