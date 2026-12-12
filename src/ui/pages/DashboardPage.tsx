import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  Filter,
  Package,
  RefreshCw,
  Search,
  ShoppingBag,
  Store,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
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
  Card,
  EmptyState,
  MetricCard,
  PageHeader,
  SegmentedControl,
  formatThb,
  formatUnits,
  getErrorMessage,
  type SegmentedOption,
} from '../components';

type DatePresetKey = 'today' | 'last7d' | 'thisMonth' | 'last3Months' | 'all';
type ChartMetricMode = 'financial' | 'units';

interface DateRange {
  startDate: string;
  endDate: string;
}

const GRANULARITY_OPTIONS: readonly SegmentedOption<TimeGranularity>[] = [
  { value: 'day', label: 'รายวัน' },
  { value: 'week', label: 'รายสัปดาห์' },
  { value: 'month', label: 'รายเดือน' },
];

const CHART_METRIC_OPTIONS: readonly SegmentedOption<ChartMetricMode>[] = [
  { value: 'financial', label: 'ต้นทุน (COGS) vs ยอดขาย' },
  { value: 'units', label: 'จำนวนขายสุทธิ (ชิ้น)' },
];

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
    default: {
      const _exhaustive: never = preset;
      return _exhaustive;
    }
  }
}

const PRESET_DEFAULT_GRANULARITY: Record<DatePresetKey, TimeGranularity> = {
  today: 'day',
  last7d: 'day',
  thisMonth: 'day',
  last3Months: 'week',
  all: 'month',
};

const DATE_PRESETS: ReadonlyArray<{ key: DatePresetKey; label: string }> = [
  { key: 'today', label: 'วันนี้' },
  { key: 'last7d', label: '7 วันล่าสุด' },
  { key: 'thisMonth', label: 'เดือนนี้' },
  { key: 'last3Months', label: '3 เดือนล่าสุด' },
  { key: 'all', label: 'ทั้งหมด' },
];

function formatPatternLabel(pattern: string): string {
  return pattern === '(none)' ? 'ไม่มีลาย (none)' : pattern;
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
  if (norm.includes('shopee')) return 'var(--wb-chart-amber)';
  if (norm.includes('tiktok')) return 'var(--wb-chart-cogs)';
  if (norm.includes('facebook')) return 'var(--wb-chart-units)';
  return 'var(--wb-chart-revenue)';
}

interface CustomTooltipPayloadItem {
  payload?: DashboardTimeSeriesRow;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: CustomTooltipPayloadItem[];
  label?: string;
}

function DashboardChartTooltip({ active, payload, label }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div className="min-w-[210px] rounded-lg border border-slate-200 bg-white/98 p-3 text-xs shadow-lg">
      <div className="border-b border-slate-100 pb-1.5 font-semibold text-slate-900">
        {row.label || label}
      </div>
      <div className="mt-2 space-y-1.5">
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-slate-600">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--wb-chart-cogs)' }}
            />
            ต้นทุนขาย (COGS)
          </span>
          <span className="tabular-nums font-semibold text-slate-900">
            {formatThb(row.cogs)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-slate-600">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--wb-chart-revenue)' }}
            />
            ประมาณการยอดขาย
          </span>
          <span className="tabular-nums font-semibold text-emerald-700">
            {formatThb(row.estimated_revenue)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-slate-600">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--wb-chart-units)' }}
            />
            จำนวนขายสุทธิ
          </span>
          <span className="tabular-nums font-semibold text-sky-700">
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

export function DashboardPage() {
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [channel, setChannel] = useState<string>('');
  const [granularity, setGranularity] = useState<TimeGranularity>('month');
  const [chartMode, setChartMode] = useState<ChartMetricMode>('financial');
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
    if (!summary || summary.by_channel.length === 0) return 0;
    return Math.max(...summary.by_channel.map((row) => row.cogs), 0);
  }, [summary]);

  const maxChannelUnits = useMemo(() => {
    if (!summary || summary.by_channel.length === 0) return 0;
    return Math.max(...summary.by_channel.map((row) => row.net_units_sold), 0);
  }, [summary]);

  const hasUnresolvedCost =
    summary !== null && summary.unresolved_cost_lines > 0;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operations Analytics"
        title="ภาพรวมยอดขายและต้นทุน"
        subtitle="สรุปจำนวนขายสุทธิ (Net Units Sold), ต้นทุนขายรวม (COGS) และประมาณการยอดขายแยกตามช่วงเวลา ช่องทาง และสินค้า"
        actions={
          <button
            type="button"
            onClick={() => void loadSummary()}
            disabled={loading}
            className="wb-btn-secondary"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            รีเฟรชข้อมูล
          </button>
        }
      />

      {/* Filter Bar */}
      <Card padding="sm">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="mr-1 flex items-center gap-1.5 text-xs font-semibold text-slate-600">
              <Filter className="h-3.5 w-3.5 text-slate-400" />
              <span>ช่วงเวลา</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {DATE_PRESETS.map((preset) => {
                const isSelected = activePreset === preset.key;
                return (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() => handleSelectPreset(preset.key)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                      isSelected
                        ? 'bg-[var(--wb-primary)] text-white shadow-xs'
                        : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="dashboard-start-date"
                className="flex items-center gap-1 text-[11px] font-medium text-slate-600"
              >
                <Calendar className="h-3 w-3 text-slate-400" />
                ตั้งแต่วันที่
              </label>
              <input
                id="dashboard-start-date"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="wb-input !w-auto !py-1.5 !text-xs"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="dashboard-end-date"
                className="flex items-center gap-1 text-[11px] font-medium text-slate-600"
              >
                <Calendar className="h-3 w-3 text-slate-400" />
                ถึงวันที่
              </label>
              <input
                id="dashboard-end-date"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="wb-input !w-auto !py-1.5 !text-xs"
              />
            </div>

            <div className="flex min-w-[165px] flex-col gap-1">
              <label
                htmlFor="dashboard-channel"
                className="text-[11px] font-medium text-slate-600"
              >
                ช่องทางขาย (Channel)
              </label>
              <select
                id="dashboard-channel"
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
                className="wb-input !py-1.5 !text-xs"
              >
                <option value="">ทุกช่องทาง</option>
                {channels.map((ch) => (
                  <option key={ch} value={ch}>
                    {ch}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </Card>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          ไม่สามารถโหลดข้อมูลภาพรวมได้: {error}
        </div>
      )}

      {/* KPI Summary Cards */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <MetricCard
          label="จำนวนขายสุทธิ (Net Units Sold)"
          value={
            summary ? (
              <span className="inline-flex items-baseline gap-1.5">
                <span>{formatUnits(summary.net_units_sold)}</span>
                <span className="text-sm font-normal text-slate-500">ชิ้น</span>
              </span>
            ) : (
              '—'
            )
          }
          icon={<ShoppingBag className="h-4 w-4" />}
          badge={<Badge variant="neutral">ตัวชี้วัดหลัก</Badge>}
          subtitle="หักยอดคืนและไม่รวมออเดอร์ที่ยกเลิก (รวมยอดขายบันทึกมือ เช่น Facebook)"
          tone="default"
        />

        <MetricCard
          label="ต้นทุนขายรวม (COGS)"
          value={summary ? formatThb(summary.total_cogs) : '—'}
          icon={<BarChart3 className="h-4 w-4" />}
          badge={<Badge variant="accent">ตัวชี้วัดหลัก</Badge>}
          subtitle="คำนวณจาก จำนวนขายสุทธิ × ต้นทุนต่อตัว (Unit Cost) ของสินค้าแต่ละแบบ"
          tone="accent"
        />

        <MetricCard
          label="ประมาณการยอดขาย (Estimated Revenue)"
          value={summary ? formatThb(summary.total_estimated_revenue) : '—'}
          icon={<TrendingUp className="h-4 w-4" />}
          badge={<Badge variant="warning">Secondary metric</Badge>}
          subtitle="ตัวชี้วัดรอง (ยังไม่หักค่าธรรมเนียมแพลตฟอร์มและส่วนลด) — อ้างอิงราคาขายในแค็ตตาล็อก"
          tone="warning"
          className="border-dashed"
        />
      </section>

      {/* Attention Summary Banner (unresolved cost lines only) */}
      {hasUnresolvedCost && summary && (
        <section className="rounded-xl border border-amber-300/90 bg-amber-50/80 p-4 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div>
                <h2 className="text-sm font-semibold text-amber-950">
                  พบรายการที่ยังไม่ทราบต้นทุน (Unresolved Cost Lines)
                </h2>
                <p className="mt-0.5 text-xs text-amber-800">
                  ช่วงเวลาและตัวกรองที่เลือกมี{' '}
                  <span className="tabular-nums font-semibold text-rose-700">
                    {formatUnits(summary.unresolved_cost_lines)} รายการ
                  </span>{' '}
                  ที่ยังคำนวณ COGS เป็น ฿0 จนกว่าจะผูกสินค้าหรือระบุต้นทุนในหน้า “รายการรอตรวจสอบ”
                </p>
              </div>
            </div>
            <Badge variant="danger" dot>
              รอระบุต้นทุน {formatUnits(summary.unresolved_cost_lines)} รายการ
            </Badge>
          </div>
        </section>
      )}

      {/* Interactive Recharts Analytics + Channel Comparison */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card
          title="แนวโน้มตามช่วงเวลา"
          subtitle={
            granularity === 'day'
              ? 'สรุปรายวัน (Daily Trend)'
              : granularity === 'week'
                ? 'สรุปรายสัปดาห์ — เริ่มวันจันทร์ (Weekly Trend)'
                : 'สรุปรายเดือน (Monthly Trend)'
          }
          actions={
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium whitespace-nowrap text-slate-500">
                  มุมมองกราฟ:
                </span>
                <SegmentedControl
                  options={GRANULARITY_OPTIONS}
                  value={granularity}
                  onChange={setGranularity}
                  size="sm"
                  ariaLabel="มุมมองกราฟรายวัน รายสัปดาห์ รายเดือน"
                />
              </div>
              <SegmentedControl
                options={CHART_METRIC_OPTIONS}
                value={chartMode}
                onChange={setChartMode}
                size="sm"
                ariaLabel="สลับข้อมูลกราฟ"
              />
            </div>
          }
          className="lg:col-span-2"
        >
          {loading && !summary ? (
            <div className="flex h-[300px] items-center justify-center text-sm text-slate-500">
              กำลังโหลดกราฟข้อมูล...
            </div>
          ) : !summary || summary.by_period.length === 0 ? (
            <EmptyState
              icon={<BarChart3 className="h-5 w-5" />}
              title="ยังไม่มีข้อมูลในช่วงเวลาที่เลือก"
              description="ลองเลือกช่วงเวลาอื่น หรือนำเข้าไฟล์ขาย / บันทึกยอดขายตรงเพื่อดูแนวโน้ม"
              className="flex h-[300px] flex-col items-center justify-center"
            />
          ) : (
            <div className="h-[300px] w-full min-w-0">
              <ResponsiveContainer width="100%" height={300} minWidth={0}>
                <ComposedChart
                  data={summary.by_period}
                  margin={{ top: 10, right: 12, left: 4, bottom: 4 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="var(--wb-chart-grid)"
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={{ stroke: '#CBD5E1' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={false}
                    tickLine={false}
                    width={64}
                    tickFormatter={(v: number) =>
                      chartMode === 'financial'
                        ? formatCompactThb(v)
                        : formatUnits(v)
                    }
                  />
                  <Tooltip content={<DashboardChartTooltip />} />
                  <Legend
                    wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }}
                  />

                  {chartMode === 'financial' ? (
                    <>
                      <Bar
                        dataKey="cogs"
                        name="ต้นทุนขาย (COGS)"
                        fill="var(--wb-chart-cogs)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={42}
                      />
                      <Line
                        type="monotone"
                        dataKey="estimated_revenue"
                        name="ประมาณการยอดขาย"
                        stroke="var(--wb-chart-revenue)"
                        strokeWidth={2.5}
                        dot={{ r: 3.5, fill: 'var(--wb-chart-revenue)' }}
                        activeDot={{ r: 5 }}
                      />
                    </>
                  ) : (
                    <>
                      <Bar
                        dataKey="net_units_sold"
                        name="จำนวนขายสุทธิ (ชิ้น)"
                        fill="var(--wb-chart-units)"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={44}
                      />
                      <Line
                        type="monotone"
                        dataKey="net_units_sold"
                        name="แนวโน้มจำนวนชิ้น"
                        stroke="var(--wb-chart-cogs)"
                        strokeWidth={2}
                        dot={{ r: 3, fill: 'var(--wb-chart-cogs)' }}
                        legendType="none"
                      />
                    </>
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        {/* Channel Breakdown Comparison */}
        <Card
          title="สัดส่วนตามช่องทางขาย"
          subtitle="เปรียบเทียบ Shopee / TikTok / Facebook และช่องทางอื่น"
          headerBadge={
            summary && summary.by_channel.length > 0 ? (
              <Badge variant="neutral">{summary.by_channel.length} ช่องทาง</Badge>
            ) : undefined
          }
        >
          {loading && !summary ? (
            <div className="flex h-[300px] items-center justify-center text-sm text-slate-500">
              กำลังโหลดข้อมูลช่องทาง...
            </div>
          ) : !summary || summary.by_channel.length === 0 ? (
            <EmptyState
              icon={<Store className="h-5 w-5" />}
              title="ไม่พบยอดขายตามช่องทาง"
              description="ข้อมูลแยกตามช่องทางจะแสดงที่นี่เมื่อมียอดขาย"
              className="flex h-[300px] flex-col items-center justify-center"
            />
          ) : (
            <div className="space-y-3.5">
              {summary.by_channel.map((row) => {
                const cogsShare =
                  summary.total_cogs > 0
                    ? Math.round((row.cogs / summary.total_cogs) * 100)
                    : 0;
                const barWidth =
                  chartMode === 'financial'
                    ? maxChannelCogs > 0
                      ? Math.max(6, Math.round((row.cogs / maxChannelCogs) * 100))
                      : 0
                    : maxChannelUnits > 0
                      ? Math.max(
                          6,
                          Math.round((row.net_units_sold / maxChannelUnits) * 100),
                        )
                      : 0;

                return (
                  <div
                    key={row.channel}
                    className="rounded-lg border border-slate-200/80 bg-slate-50/55 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: getChannelColor(row.channel) }}
                        />
                        <span className="truncate text-sm font-semibold text-slate-900">
                          {row.channel}
                        </span>
                      </div>
                      <span className="tabular-nums text-xs font-medium text-slate-500">
                        {cogsShare}% COGS
                      </span>
                    </div>

                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200/80">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${barWidth}%`,
                          backgroundColor: getChannelColor(row.channel),
                        }}
                      />
                    </div>

                    <div className="mt-2.5 grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <div className="text-[10px] text-slate-500">ขายสุทธิ</div>
                        <div className="tabular-nums font-semibold text-slate-900">
                          {formatUnits(row.net_units_sold)} ชิ้น
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-500">COGS</div>
                        <div className="tabular-nums font-semibold text-slate-900">
                          {formatThb(row.cogs)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] text-slate-500">ประมาณการ</div>
                        <div className="tabular-nums font-medium text-emerald-700">
                          {formatThb(row.estimated_revenue)}
                        </div>
                      </div>
                    </div>

                    {row.unresolved_cost_lines > 0 && (
                      <div className="mt-2 border-t border-slate-200/70 pt-1.5 text-[11px] font-medium text-rose-700">
                        รอระบุต้นทุน {formatUnits(row.unresolved_cost_lines)} รายการ
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </section>

      {/* Period Breakdown Table */}
      <Card
        title="ตารางสรุปตามช่วงเวลา (By Period)"
        subtitle="เรียงตามลำดับเวลา จากข้อมูลที่จัดกลุ่มตามความละเอียดที่เลือก"
        headerBadge={
          summary && summary.by_period.length > 0 ? (
            <Badge variant="neutral">
              {formatUnits(summary.by_period.length)} ช่วงเวลา
            </Badge>
          ) : undefined
        }
        padding="none"
      >
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr>
                <th className="wb-th text-left">ช่วงเวลา</th>
                <th className="wb-th text-right">จำนวนขายสุทธิ</th>
                <th className="wb-th text-right">ต้นทุนขายรวม (COGS)</th>
                <th className="wb-th text-right">ประมาณการยอดขาย</th>
                <th className="wb-th text-right">รอระบุต้นทุน</th>
              </tr>
            </thead>
            <tbody className="bg-white">
              {loading && !summary ? (
                <tr>
                  <td colSpan={5} className="wb-td py-8 text-center text-slate-500">
                    กำลังโหลดข้อมูล...
                  </td>
                </tr>
              ) : !summary || summary.by_period.length === 0 ? (
                <tr>
                  <td colSpan={5} className="wb-td py-8 text-center text-slate-500">
                    ไม่พบข้อมูลตามช่วงเวลาที่เลือก
                  </td>
                </tr>
              ) : (
                summary.by_period.map((row) => (
                  <tr key={row.bucket_key} className="hover:bg-slate-50/70">
                    <td className="wb-td font-medium text-slate-900">
                      <span>{row.label}</span>
                      <span className="ml-2 font-mono text-[11px] text-slate-400">
                        {row.bucket_key}
                      </span>
                    </td>
                    <td className="wb-td tabular-nums text-right font-medium text-slate-900">
                      {formatUnits(row.net_units_sold)}
                    </td>
                    <td className="wb-td tabular-nums text-right font-semibold text-slate-900">
                      {formatThb(row.cogs)}
                    </td>
                    <td className="wb-td tabular-nums text-right text-slate-700">
                      {formatThb(row.estimated_revenue)}
                    </td>
                    <td className="wb-td tabular-nums text-right">
                      {row.unresolved_cost_lines > 0 ? (
                        <Badge variant="danger">
                          {formatUnits(row.unresolved_cost_lines)} รายการ
                        </Badge>
                      ) : (
                        <span className="text-xs text-slate-400">ครบถ้วน</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {summary && summary.by_period.length > 0 && (
              <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold text-slate-900">
                <tr>
                  <td className="px-4 py-3">รวมทั้งหมด</td>
                  <td className="tabular-nums px-4 py-3 text-right">
                    {formatUnits(summary.net_units_sold)}
                  </td>
                  <td className="tabular-nums px-4 py-3 text-right">
                    {formatThb(summary.total_cogs)}
                  </td>
                  <td className="tabular-nums px-4 py-3 text-right">
                    {formatThb(summary.total_estimated_revenue)}
                  </td>
                  <td className="tabular-nums px-4 py-3 text-right text-xs font-medium text-slate-600">
                    {summary.unresolved_cost_lines > 0
                      ? `${formatUnits(summary.unresolved_cost_lines)} รายการ`
                      : 'ครบถ้วน'}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </Card>

      {/* Breakdown by Product */}
      <Card
        title="สรุปตามสินค้า (By Product)"
        subtitle="จัดกลุ่มตาม Product (รหัสสินค้า + ลาย) เรียงตามต้นทุนขายรวมสูงสุด"
        headerBadge={
          summary ? (
            <Badge variant="neutral">
              {formatUnits(filteredProducts.length)} รายการ
            </Badge>
          ) : undefined
        }
        actions={
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={productQuery}
              onChange={(e) => setProductQuery(e.target.value)}
              placeholder="ค้นหารหัสสินค้า, ลาย, ชื่อ..."
              className="wb-input !py-1.5 !pl-9 !text-xs"
            />
          </div>
        }
        padding="none"
      >
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr>
                <th className="wb-th text-left">รหัสสินค้า</th>
                <th className="wb-th text-left">ลาย (Pattern)</th>
                <th className="wb-th text-left">ชื่อสินค้า</th>
                <th className="wb-th text-right">จำนวนขายสุทธิ</th>
                <th className="wb-th text-right">ต้นทุนขาย (COGS)</th>
                <th className="wb-th text-right">ประมาณการยอดขาย</th>
                <th className="wb-th text-right">ยังไม่ทราบต้นทุน</th>
              </tr>
            </thead>
            <tbody className="bg-white">
              {loading && !summary ? (
                <tr>
                  <td colSpan={7} className="wb-td py-8 text-center text-slate-500">
                    กำลังโหลดข้อมูล...
                  </td>
                </tr>
              ) : filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="wb-td py-8 text-center text-slate-500">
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
                    className="hover:bg-slate-50/70"
                  >
                    <td className="wb-td font-mono font-medium text-slate-900">
                      {row.product_code ?? (
                        <Badge variant="danger">ไม่มีรหัส</Badge>
                      )}
                    </td>
                    <td className="wb-td">
                      <Badge variant="neutral">
                        {formatPatternLabel(row.pattern)}
                      </Badge>
                    </td>
                    <td
                      className="wb-td max-w-xs truncate text-slate-700"
                      title={row.product_name}
                    >
                      {row.product_name}
                    </td>
                    <td className="wb-td tabular-nums text-right font-medium text-slate-900">
                      {formatUnits(row.net_units_sold)}
                    </td>
                    <td className="wb-td tabular-nums text-right font-semibold text-slate-900">
                      {formatThb(row.cogs)}
                    </td>
                    <td className="wb-td tabular-nums text-right text-slate-700">
                      {formatThb(row.estimated_revenue)}
                    </td>
                    <td className="wb-td tabular-nums text-right">
                      {row.unresolved_cost_lines > 0 ? (
                        <Badge variant="danger">
                          {formatUnits(row.unresolved_cost_lines)} รายการ
                        </Badge>
                      ) : (
                        <span className="text-slate-400">0</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
