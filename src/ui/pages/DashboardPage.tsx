import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Package,
  Search,
  Store,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { TimeGranularity } from '../../core/types';
import {
  getDashboardSummary,
  listChannels,
  type DashboardFilter,
  type DashboardSummary,
  type DashboardTimeSeriesRow,
} from '../../api/client';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import {
  Badge,
  EmptyState,
  formatThb,
  formatUnits,
  getErrorMessage,
} from '../components';

export interface DashboardPageProps {
  onOpenAttention?: () => void;
}

type DatePresetKey = 'today' | 'last7d' | 'thisMonth' | 'last3Months' | 'all';
type ChartMetricMode = 'financial' | 'units';
type DrilldownTab = 'trend' | 'channels' | 'products' | 'periods';

interface DateRange {
  startDate: string;
  endDate: string;
}

const DATE_PRESETS: ReadonlyArray<{ key: DatePresetKey; label: string }> = [
  { key: 'today', label: 'วันนี้' },
  { key: 'last7d', label: '7 วัน' },
  { key: 'thisMonth', label: 'เดือนนี้' },
  { key: 'last3Months', label: '3 เดือน' },
  { key: 'all', label: 'ทั้งหมด' },
];

const GRANULARITY_OPTIONS: ReadonlyArray<{
  value: TimeGranularity;
  label: string;
}> = [
  { value: 'day', label: 'รายวัน' },
  { value: 'week', label: 'รายสัปดาห์' },
  { value: 'month', label: 'รายเดือน' },
];

const DRILLDOWN_TABS: ReadonlyArray<{ key: DrilldownTab; label: string }> = [
  { key: 'trend', label: 'แนวโน้มตามเวลา' },
  { key: 'channels', label: 'แยกตามช่องทาง' },
  { key: 'products', label: 'อันดับสินค้า' },
  { key: 'periods', label: 'ตารางรายงวด' },
];

const PRESET_DEFAULT_GRANULARITY: Record<DatePresetKey, TimeGranularity> = {
  today: 'day',
  last7d: 'day',
  thisMonth: 'day',
  last3Months: 'week',
  all: 'month',
};

function formatLocalDateInput(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getPresetRange(preset: DatePresetKey): DateRange {
  const now = new Date();
  const todayStr = formatLocalDateInput(now);

  switch (preset) {
    case 'today':
      return { startDate: todayStr, endDate: todayStr };
    case 'last7d': {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
      return { startDate: formatLocalDateInput(start), endDate: todayStr };
    }
    case 'thisMonth': {
      const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
      const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return {
        startDate: formatLocalDateInput(firstDay),
        endDate: formatLocalDateInput(lastDay),
      };
    }
    case 'last3Months': {
      const start = new Date(now.getFullYear(), now.getMonth() - 2, 1);
      const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return {
        startDate: formatLocalDateInput(start),
        endDate: formatLocalDateInput(lastDay),
      };
    }
    case 'all':
      return { startDate: '', endDate: '' };
  }
}

function formatPatternLabel(pattern: string): string {
  return pattern === '(none)' ? 'ไม่มีลาย' : pattern;
}

function formatCompactThb(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    return `฿${(value / 1_000_000).toFixed(1)}M`;
  }
  if (Math.abs(value) >= 1_000) {
    return `฿${(value / 1_000).toFixed(0)}k`;
  }
  return `฿${value}`;
}

function getChannelColor(channel: string): string {
  const norm = channel.trim().toLowerCase();
  if (norm.includes('shopee')) return '#EA580C';
  if (norm.includes('tiktok')) return '#1E293B';
  if (norm.includes('facebook')) return '#0284C7';
  return '#0D9488';
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: DashboardTimeSeriesRow }>;
  label?: string;
}

function DashboardChartTooltip({ active, payload, label }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div className="min-w-[200px] rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs shadow-lg">
      <div className="border-b border-slate-100 pb-1.5 font-semibold text-slate-900">
        {row.label || label}
      </div>
      <div className="mt-2 space-y-1.5">
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-slate-600">
            <span className="h-2 w-2 rounded-full bg-slate-800" />
            ต้นทุนขาย
          </span>
          <span className="tabular-nums font-semibold text-slate-900">
            {formatThb(row.cogs)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-slate-600">
            <span className="h-2 w-2 rounded-full bg-teal-600" />
            ประมาณการยอดขาย
          </span>
          <span className="tabular-nums font-semibold text-teal-700">
            {formatThb(row.estimated_revenue)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-600">จำนวนขายสุทธิ</span>
          <span className="tabular-nums font-medium text-slate-800">
            {formatUnits(row.net_units_sold)} ชิ้น
          </span>
        </div>
        {row.unresolved_cost_lines > 0 && (
          <div className="mt-1.5 border-t border-slate-100 pt-1.5 text-[11px] font-medium text-rose-700">
            รอระบุต้นทุน {formatUnits(row.unresolved_cost_lines)} รายการ
          </div>
        )}
      </div>
    </div>
  );
}

export function DashboardPage({ onOpenAttention }: DashboardPageProps) {
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [channel, setChannel] = useState<string>('');
  const [granularity, setGranularity] = useState<TimeGranularity>('month');
  const [chartMode, setChartMode] = useState<ChartMetricMode>('financial');
  const [activeTab, setActiveTab] = useState<DrilldownTab>('trend');
  const [channels, setChannels] = useState<string[]>([]);
  const [productQuery, setProductQuery] = useState<string>('');

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadChannels = useCallback(async () => {
    try {
      const list = await listChannels();
      setChannels(list);
    } catch {
      // Channel list is non-fatal; dashboard summary still loads.
    }
  }, []);

  const loadSummary = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!options.silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const filter: DashboardFilter = { granularity };
        if (startDate.trim().length > 0) filter.startDate = startDate.trim();
        if (endDate.trim().length > 0) filter.endDate = endDate.trim();
        if (channel.trim().length > 0) filter.channel = channel.trim();
        const data = await getDashboardSummary(filter);
        setSummary(data);
      } catch (err) {
        setError(getErrorMessage(err));
      } finally {
        if (!options.silent) {
          setLoading(false);
        }
      }
    },
    [startDate, endDate, channel, granularity],
  );

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useLiveRefresh({
    onRefresh: () => loadSummary({ silent: true }),
  });

  const presetRanges = useMemo(() => {
    const map = new Map<DatePresetKey, DateRange>();
    for (const preset of DATE_PRESETS) {
      map.set(preset.key, getPresetRange(preset.key));
    }
    return map;
  }, []);

  const activePreset = useMemo<DatePresetKey | null>(() => {
    for (const preset of DATE_PRESETS) {
      const range = presetRanges.get(preset.key);
      if (range && range.startDate === startDate && range.endDate === endDate) {
        return preset.key;
      }
    }
    return null;
  }, [presetRanges, startDate, endDate]);

  const handleSelectPreset = (preset: DatePresetKey) => {
    const range = getPresetRange(preset);
    setStartDate(range.startDate);
    setEndDate(range.endDate);
    setGranularity(PRESET_DEFAULT_GRANULARITY[preset]);
  };

  const filteredProducts = useMemo(() => {
    if (!summary) return [];
    const q = productQuery.trim().toLowerCase();
    if (!q) return summary.by_product;
    return summary.by_product.filter((row) => {
      const code = (row.product_code ?? '').toLowerCase();
      const pat = row.pattern.toLowerCase();
      const name = row.product_name.toLowerCase();
      return code.includes(q) || pat.includes(q) || name.includes(q);
    });
  }, [summary, productQuery]);

  const maxChannelCogs = useMemo(() => {
    if (!summary || summary.by_channel.length === 0) return 1;
    return Math.max(...summary.by_channel.map((row) => row.cogs), 1);
  }, [summary]);

  const grossProfit = summary
    ? summary.total_estimated_revenue - summary.total_cogs
    : 0;

  const grossMarginPct =
    summary && summary.total_estimated_revenue > 0
      ? Math.round((grossProfit / summary.total_estimated_revenue) * 100)
      : null;

  return (
    <div className="space-y-5">
      {/* Unified Command Header */}
      <header className="flex flex-col gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-2xs xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.02em] text-slate-950">
            ภาพรวมยอดขายและต้นทุน
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl bg-slate-100 p-1">
            {DATE_PRESETS.map((preset) => {
              const active = activePreset === preset.key;
              return (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => handleSelectPreset(preset.key)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-all duration-150 ease-out active:scale-[0.97] ${
                    active
                      ? 'bg-white text-slate-950 shadow-xs'
                      : 'text-slate-600 hover:text-slate-950'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <input
              id="dashboard-start-date"
              type="date"
              aria-label="ตั้งแต่วันที่"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="h-8 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none"
            />
            <span className="text-xs text-slate-400">–</span>
            <input
              id="dashboard-end-date"
              type="date"
              aria-label="ถึงวันที่"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="h-8 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none"
            />
          </div>

          <select
            id="dashboard-channel"
            aria-label="ช่องทางขาย"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            className="h-8 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-700 focus:border-teal-600 focus:bg-white focus:outline-none"
          >
            <option value="">ทุกช่องทาง</option>
            {channels.map((ch) => (
              <option key={ch} value={ch}>
                {ch}
              </option>
            ))}
          </select>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800"
        >
          <span>ไม่สามารถโหลดข้อมูลภาพรวมได้: {error}</span>
          <button
            type="button"
            onClick={() => void loadSummary()}
            className="shrink-0 font-semibold underline hover:text-rose-950"
          >
            ลองใหม่
          </button>
        </div>
      )}

      {/* 3 Focused KPI Blocks */}
      <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
        {loading && !summary ? (
          Array.from({ length: 3 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs"
            >
              <div className="h-3 w-24 animate-pulse rounded bg-slate-200" />
              <div className="mt-3 h-8 w-32 animate-pulse rounded bg-slate-200" />
              <div className="mt-2 h-3 w-40 animate-pulse rounded bg-slate-100" />
            </div>
          ))
        ) : (
          <>
            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
              <div className="text-xs font-medium text-slate-500">
                ต้นทุนขายรวม
              </div>
              <div className="tabular-nums mt-2 text-2xl font-semibold tracking-[-0.02em] text-slate-950">
                {summary ? formatThb(summary.total_cogs) : '—'}
              </div>
              <div className="mt-1.5 text-xs text-slate-400">
                {summary && summary.unresolved_cost_lines > 0 ? (
                  onOpenAttention ? (
                    <button
                      type="button"
                      onClick={onOpenAttention}
                      className="inline-flex items-center gap-1 font-medium text-amber-700 hover:underline"
                    >
                      <AlertTriangle className="h-3.5 w-3.5" />
                      รอระบุต้นทุน {formatUnits(summary.unresolved_cost_lines)} รายการ
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      รอระบุต้นทุน {formatUnits(summary.unresolved_cost_lines)} รายการ
                    </span>
                  )
                ) : (
                  'คำนวณต้นทุนครบทุกรายการแล้ว'
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
                <span>ประมาณการยอดขาย</span>
                {grossMarginPct !== null && (
                  <span className="tabular-nums rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-700">
                    กำไรขั้นต้น {grossMarginPct}%
                  </span>
                )}
              </div>
              <div className="tabular-nums mt-2 text-2xl font-semibold tracking-[-0.02em] text-teal-700">
                {summary ? formatThb(summary.total_estimated_revenue) : '—'}
              </div>
              <div className="mt-1.5 text-xs text-slate-400">
                กำไรขั้นต้นประมาณ {summary ? formatThb(grossProfit) : '—'} · ก่อนหักค่าธรรมเนียม
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs">
              <div className="text-xs font-medium text-slate-500">
                จำนวนขายสุทธิ
              </div>
              <div className="tabular-nums mt-2 text-2xl font-semibold tracking-[-0.02em] text-slate-950">
                {summary ? formatUnits(summary.net_units_sold) : '—'}
                <span className="ml-1.5 text-sm font-normal text-slate-400">
                  ชิ้น
                </span>
              </div>
              <div className="mt-1.5 text-xs text-slate-400">
                หักยอดคืนแล้ว · จาก {summary ? summary.by_channel.length : 0} ช่องทางขาย
              </div>
            </div>
          </>
        )}
      </section>

      {/* Tabbed Drilldown Workspace */}
      <section className="rounded-2xl border border-slate-200/80 bg-white shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-5 pt-3">
          <div className="flex items-center gap-1 overflow-x-auto" role="tablist">
            {DRILLDOWN_TABS.map((tab) => {
              const isSelected = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveTab(tab.key)}
                  className={`relative shrink-0 px-3 py-2.5 text-xs font-medium transition-colors duration-150 ${
                    isSelected
                      ? 'text-slate-950'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {tab.label}
                  {isSelected && (
                    <span className="absolute right-2 bottom-0 left-2 h-0.5 rounded-full bg-teal-600" />
                  )}
                </button>
              );
            })}
          </div>

          {activeTab === 'trend' && (
            <div className="flex flex-wrap items-center gap-2 pb-2">
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs">
                {GRANULARITY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setGranularity(opt.value)}
                    className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                      granularity === opt.value
                        ? 'bg-white text-slate-950 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setChartMode('financial')}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    chartMode === 'financial'
                      ? 'bg-white text-slate-950 shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  ยอดเงิน
                </button>
                <button
                  type="button"
                  onClick={() => setChartMode('units')}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    chartMode === 'units'
                      ? 'bg-white text-slate-950 shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  จำนวนชิ้น
                </button>
              </div>
            </div>
          )}

          {activeTab === 'products' && (
            <div className="relative mb-2 w-full sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={productQuery}
                onChange={(e) => setProductQuery(e.target.value)}
                placeholder="ค้นหารหัส ลาย หรือชื่อสินค้า"
                className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 pr-3 pl-8 text-xs text-slate-800 focus:border-teal-600 focus:bg-white focus:outline-none"
              />
            </div>
          )}
        </div>

        <div className="p-5">
          {/* Tab 1: Trend Chart */}
          {activeTab === 'trend' && (
            <div className="h-[320px] w-full min-w-0">
              {loading && !summary ? (
                <div className="h-full w-full animate-pulse rounded-xl bg-slate-100" />
              ) : !summary || summary.by_period.length === 0 ? (
                <EmptyState
                  icon={<BarChart3 className="h-5 w-5" />}
                  title="ยังไม่มีข้อมูลในช่วงเวลาที่เลือก"
                  description="ลองเลือกช่วงเวลาอื่น หรือนำเข้าไฟล์ขายเพื่อดูแนวโน้ม"
                  className="flex h-full flex-col items-center justify-center"
                />
              ) : (
                <ResponsiveContainer width="100%" height={320} minWidth={0}>
                  <ComposedChart
                    data={summary.by_period}
                    margin={{ top: 10, right: 10, left: 0, bottom: 0 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--wb-chart-grid)"
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: '#64748B' }}
                      axisLine={false}
                      tickLine={false}
                      width={58}
                      tickFormatter={(v: number) =>
                        chartMode === 'financial'
                          ? formatCompactThb(v)
                          : formatUnits(v)
                      }
                    />
                    <Tooltip content={<DashboardChartTooltip />} />
                    {chartMode === 'financial' ? (
                      <>
                        <Bar
                          dataKey="cogs"
                          name="ต้นทุนขาย"
                          fill="var(--wb-chart-cogs)"
                          radius={[4, 4, 0, 0]}
                          maxBarSize={38}
                        />
                        <Line
                          type="monotone"
                          dataKey="estimated_revenue"
                          name="ประมาณการยอดขาย"
                          stroke="var(--wb-chart-revenue)"
                          strokeWidth={2.25}
                          dot={{ r: 3.5, fill: 'var(--wb-chart-revenue)' }}
                          activeDot={{ r: 5 }}
                        />
                      </>
                    ) : (
                      <Bar
                        dataKey="net_units_sold"
                        name="จำนวนขายสุทธิ"
                        fill="var(--wb-chart-units)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={42}
                      />
                    )}
                  </ComposedChart>
                </ResponsiveContainer>
              )}
            </div>
          )}

          {/* Tab 2: Channels */}
          {activeTab === 'channels' && (
            <div className="divide-y divide-slate-100">
              {!summary || summary.by_channel.length === 0 ? (
                <EmptyState
                  icon={<Store className="h-5 w-5" />}
                  title="ไม่พบยอดขายตามช่องทาง"
                  description="ข้อมูลแยกตามช่องทางจะแสดงที่นี่เมื่อมียอดขาย"
                  className="py-10"
                />
              ) : (
                summary.by_channel.map((row) => {
                  const share =
                    summary.total_cogs > 0
                      ? Math.round((row.cogs / summary.total_cogs) * 100)
                      : 0;
                  const barWidth = Math.max(
                    4,
                    Math.round((row.cogs / maxChannelCogs) * 100),
                  );
                  return (
                    <div
                      key={row.channel}
                      className="grid grid-cols-1 items-center gap-3 py-3.5 sm:grid-cols-12"
                    >
                      <div className="flex items-center gap-2.5 sm:col-span-3">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: getChannelColor(row.channel) }}
                        />
                        <span className="text-sm font-medium text-slate-900">
                          {row.channel}
                        </span>
                      </div>
                      <div className="sm:col-span-4">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${barWidth}%`,
                              backgroundColor: getChannelColor(row.channel),
                            }}
                          />
                        </div>
                      </div>
                      <div className="tabular-nums flex flex-wrap items-center justify-between gap-3 text-xs sm:col-span-5 sm:justify-end">
                        <span className="text-slate-500">
                          {formatUnits(row.net_units_sold)} ชิ้น
                        </span>
                        <span className="font-semibold text-slate-900">
                          ต้นทุน {formatThb(row.cogs)} ({share}%)
                        </span>
                        <span className="font-medium text-teal-700">
                          ยอดขาย {formatThb(row.estimated_revenue)}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Tab 3: Products */}
          {activeTab === 'products' && (
            <div className="overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 text-left font-medium">รหัสสินค้า</th>
                    <th className="px-3 py-2 text-left font-medium">ลาย</th>
                    <th className="px-3 py-2 text-left font-medium">ชื่อสินค้า</th>
                    <th className="px-3 py-2 text-right font-medium">ขายสุทธิ</th>
                    <th className="px-3 py-2 text-right font-medium">ต้นทุนขาย</th>
                    <th className="px-3 py-2 text-right font-medium">ประมาณการยอดขาย</th>
                    <th className="py-2 pl-3 text-right font-medium">สถานะต้นทุน</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredProducts.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        <div className="inline-flex items-center gap-2">
                          <Package className="h-4 w-4 text-slate-400" />
                          <span>ไม่พบรายการสินค้าที่ตรงกับตัวกรอง</span>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredProducts.map((row, idx) => (
                      <tr
                        key={`${row.product_id ?? 'unresolved'}-${row.product_code ?? 'none'}-${row.pattern}-${idx}`}
                        className="hover:bg-slate-50"
                      >
                        <td className="py-2.5 pr-3 font-mono font-medium text-slate-900">
                          {row.product_code ?? (
                            <Badge variant="danger">ไม่มีรหัส</Badge>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600">
                          {formatPatternLabel(row.pattern)}
                        </td>
                        <td
                          className="max-w-xs truncate px-3 py-2.5 text-slate-800"
                          title={row.product_name}
                        >
                          {row.product_name}
                        </td>
                        <td className="tabular-nums px-3 py-2.5 text-right text-slate-700">
                          {formatUnits(row.net_units_sold)}
                        </td>
                        <td className="tabular-nums px-3 py-2.5 text-right font-semibold text-slate-900">
                          {formatThb(row.cogs)}
                        </td>
                        <td className="tabular-nums px-3 py-2.5 text-right text-teal-700">
                          {formatThb(row.estimated_revenue)}
                        </td>
                        <td className="tabular-nums py-2.5 pl-3 text-right">
                          {row.unresolved_cost_lines > 0 ? (
                            <Badge variant="danger">
                              รอระบุ {formatUnits(row.unresolved_cost_lines)} รายการ
                            </Badge>
                          ) : (
                            <span className="text-slate-400">ครบถ้วน</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Tab 4: Periods */}
          {activeTab === 'periods' && (
            <div className="overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 text-left font-medium">ช่วงเวลา</th>
                    <th className="px-3 py-2 text-right font-medium">จำนวนขายสุทธิ</th>
                    <th className="px-3 py-2 text-right font-medium">ต้นทุนขาย</th>
                    <th className="px-3 py-2 text-right font-medium">ประมาณการยอดขาย</th>
                    <th className="py-2 pl-3 text-right font-medium">สถานะต้นทุน</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!summary || summary.by_period.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">
                        ไม่พบข้อมูลตามช่วงเวลาที่เลือก
                      </td>
                    </tr>
                  ) : (
                    summary.by_period.map((row) => (
                      <tr key={row.bucket_key} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-medium text-slate-900">
                          <span>{row.label}</span>
                          <span className="ml-2 font-mono text-[11px] text-slate-400">
                            {row.bucket_key}
                          </span>
                        </td>
                        <td className="tabular-nums px-3 py-2.5 text-right text-slate-700">
                          {formatUnits(row.net_units_sold)}
                        </td>
                        <td className="tabular-nums px-3 py-2.5 text-right font-semibold text-slate-900">
                          {formatThb(row.cogs)}
                        </td>
                        <td className="tabular-nums px-3 py-2.5 text-right text-teal-700">
                          {formatThb(row.estimated_revenue)}
                        </td>
                        <td className="tabular-nums py-2.5 pl-3 text-right">
                          {row.unresolved_cost_lines > 0 ? (
                            <Badge variant="danger">
                              รอระบุ {formatUnits(row.unresolved_cost_lines)} รายการ
                            </Badge>
                          ) : (
                            <span className="text-slate-400">ครบถ้วน</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {summary && summary.by_period.length > 0 && (
                  <tfoot className="border-t border-slate-200 bg-slate-50/70 font-semibold text-slate-900">
                    <tr>
                      <td className="py-2.5 pr-3">รวมทั้งหมด</td>
                      <td className="tabular-nums px-3 py-2.5 text-right">
                        {formatUnits(summary.net_units_sold)}
                      </td>
                      <td className="tabular-nums px-3 py-2.5 text-right">
                        {formatThb(summary.total_cogs)}
                      </td>
                      <td className="tabular-nums px-3 py-2.5 text-right text-teal-700">
                        {formatThb(summary.total_estimated_revenue)}
                      </td>
                      <td className="tabular-nums py-2.5 pl-3 text-right text-slate-600">
                        {summary.unresolved_cost_lines > 0
                          ? `รอระบุ ${formatUnits(summary.unresolved_cost_lines)} รายการ`
                          : 'ครบถ้วน'}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
