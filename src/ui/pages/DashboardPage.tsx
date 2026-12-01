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
  TrendingUp,
} from 'lucide-react';
import {
  getDashboardSummary,
  listChannels,
  type DashboardFilter,
  type DashboardSummary,
} from '../../db';

function formatLocalDateInput(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function getCurrentMonthRange(): { startDate: string; endDate: string } {
  const now = new Date();
  const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return {
    startDate: formatLocalDateInput(firstDay),
    endDate: formatLocalDateInput(lastDay),
  };
}

function formatThb(amount: number): string {
  return `฿${amount.toLocaleString('th-TH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatUnits(units: number): string {
  return units.toLocaleString('th-TH');
}

function formatPatternLabel(pattern: string): string {
  return pattern === '(none)' ? 'ไม่มีลาย (none)' : pattern;
}

export function DashboardPage() {
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [channel, setChannel] = useState<string>('');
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

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const filter: DashboardFilter = {};
      if (startDate.trim().length > 0) filter.startDate = startDate.trim();
      if (endDate.trim().length > 0) filter.endDate = endDate.trim();
      if (channel.trim().length > 0) filter.channel = channel.trim();
      const data = await getDashboardSummary(filter);
      setSummary(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, channel]);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const monthRange = useMemo(() => getCurrentMonthRange(), []);
  const isAllPreset = startDate === '' && endDate === '';
  const isThisMonthPreset =
    startDate === monthRange.startDate && endDate === monthRange.endDate;

  const handleSelectAllDates = () => {
    setStartDate('');
    setEndDate('');
  };

  const handleSelectThisMonth = () => {
    const range = getCurrentMonthRange();
    setStartDate(range.startDate);
    setEndDate(range.endDate);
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

  const hasAttentionIssues =
    summary !== null &&
    (summary.unresolved_cost_lines > 0 || summary.unmatched_color_units > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">
            ภาพรวมยอดขายและต้นทุน
          </h1>
          <p className="mt-1 text-sm text-stone-600">
            สรุปจำนวนขายสุทธิ (Net Units Sold), ต้นทุนขายรวม (COGS) และประมาณการยอดขายแยกตามช่องทางและสินค้า
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadSummary()}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-sm font-medium text-stone-700 shadow-xs transition hover:bg-stone-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          รีเฟรชข้อมูล
        </button>
      </div>

      {/* Filter Bar */}
      <section className="rounded-xl border border-stone-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex items-center gap-2 self-center text-sm font-medium text-stone-700">
            <Filter className="h-4 w-4 text-stone-500" />
            <span>ตัวกรอง</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSelectAllDates}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                isAllPreset
                  ? 'bg-stone-900 text-white'
                  : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
              }`}
            >
              ทั้งหมด
            </button>
            <button
              type="button"
              onClick={handleSelectThisMonth}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                isThisMonthPreset
                  ? 'bg-stone-900 text-white'
                  : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
              }`}
            >
              เดือนนี้
            </button>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="dashboard-start-date"
              className="flex items-center gap-1 text-xs font-medium text-stone-600"
            >
              <Calendar className="h-3.5 w-3.5" />
              ตั้งแต่วันที่
            </label>
            <input
              id="dashboard-start-date"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900 focus:border-stone-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="dashboard-end-date"
              className="flex items-center gap-1 text-xs font-medium text-stone-600"
            >
              <Calendar className="h-3.5 w-3.5" />
              ถึงวันที่
            </label>
            <input
              id="dashboard-end-date"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900 focus:border-stone-500 focus:outline-none"
            />
          </div>

          <div className="flex min-w-[180px] flex-col gap-1">
            <label
              htmlFor="dashboard-channel"
              className="text-xs font-medium text-stone-600"
            >
              ช่องทางขาย (Channel)
            </label>
            <select
              id="dashboard-channel"
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900 focus:border-stone-500 focus:outline-none"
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
      </section>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          ไม่สามารถโหลดข้อมูลภาพรวมได้: {error}
        </div>
      )}

      {/* KPI Cards */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {/* Primary Metric 1: Net Units Sold */}
        <div className="rounded-xl border border-stone-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-stone-600">
              จำนวนขายสุทธิ (Net Units Sold)
            </span>
            <span className="rounded-md bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700">
              ตัวชี้วัดหลัก
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <ShoppingBag className="h-5 w-5 shrink-0 text-stone-700" />
            <span className="text-3xl font-bold tracking-tight text-stone-900 tabular-nums">
              {summary ? formatUnits(summary.net_units_sold) : '—'}
            </span>
            <span className="text-sm text-stone-500">ตัว</span>
          </div>
          <p className="mt-2 text-xs text-stone-500">
            หักยอดคืนและไม่รวมออเดอร์ที่ยกเลิกแล้ว (รวมยอดขายบันทึกมือ เช่น Facebook)
          </p>
        </div>

        {/* Primary Metric 2: COGS */}
        <div className="rounded-xl border border-stone-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-stone-600">
              ต้นทุนขายรวม (COGS)
            </span>
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
              ตัวชี้วัดหลัก
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <BarChart3 className="h-5 w-5 shrink-0 text-emerald-700" />
            <span className="text-3xl font-bold tracking-tight text-stone-900 tabular-nums">
              {summary ? formatThb(summary.total_cogs) : '—'}
            </span>
          </div>
          <p className="mt-2 text-xs text-stone-500">
            คำนวณจาก จำนวนขายสุทธิ × ต้นทุนต่อตัว (Unit Cost) ของสินค้าแต่ละแบบ
          </p>
        </div>

        {/* Secondary Metric: Estimated Revenue */}
        <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50/70 p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-stone-600">
              ประมาณการยอดขาย (Estimated Revenue)
            </span>
            <span className="shrink-0 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
              Secondary metric
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <TrendingUp className="h-5 w-5 shrink-0 text-stone-500" />
            <span className="text-3xl font-bold tracking-tight text-stone-800 tabular-nums">
              {summary ? formatThb(summary.total_estimated_revenue) : '—'}
            </span>
          </div>
          <p className="mt-2 text-xs font-medium text-amber-800">
            ตัวชี้วัดรอง (ยังไม่หักค่าธรรมเนียมแพลตฟอร์มและส่วนลด) — อ้างอิงจากราคาขายในแค็ตตาล็อก
          </p>
        </div>
      </section>

      {/* Attention Summary Card (only rendered if > 0) */}
      {hasAttentionIssues && summary && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-xs">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="flex-1 space-y-2">
              <div>
                <h2 className="text-sm font-semibold text-amber-950">
                  รายการที่รอการตรวจสอบเพิ่มเติม (Needs Attention)
                </h2>
                <p className="text-xs text-amber-800">
                  ช่วงเวลาและตัวกรองที่เลือกมีรายการที่ยังไม่สมบูรณ์ดังนี้
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                {summary.unresolved_cost_lines > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-white px-3.5 py-2">
                    <div className="text-xs text-stone-600">
                      รายการที่ยังไม่ทราบต้นทุน (Unresolved Cost Lines)
                    </div>
                    <div className="mt-0.5 text-lg font-semibold text-rose-700 tabular-nums">
                      {formatUnits(summary.unresolved_cost_lines)} รายการ
                    </div>
                    <div className="text-[11px] text-stone-500">
                      ยังนับรวมใน COGS เป็น ฿0.00 จนกว่าจะผูกสินค้าหรือระบุต้นทุน
                    </div>
                  </div>
                )}
                {summary.unmatched_color_units > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-white px-3.5 py-2">
                    <div className="text-xs text-stone-600">
                      จำนวนหน่วยที่ยังไม่จับคู่สี (Unmatched Color Units)
                    </div>
                    <div className="mt-0.5 text-lg font-semibold text-amber-700 tabular-nums">
                      {formatUnits(summary.unmatched_color_units)} ตัว
                    </div>
                    <div className="text-[11px] text-stone-500">
                      ไม่บล็อกการคำนวณ COGS แต่ต้องจับคู่สีเพื่อตัดสต็อกรายสีให้ครบถ้วน
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Breakdown by Channel */}
      <section className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-xs">
        <div className="border-b border-stone-200 px-5 py-3.5">
          <h2 className="text-base font-semibold text-stone-900">
            สรุปตามช่องทาง (By Channel)
          </h2>
          <p className="text-xs text-stone-500">
            เปรียบเทียบยอดขายสุทธิ ต้นทุนขาย และประมาณการยอดขายของ Shopee, TikTok และการขายบันทึกมือ (เช่น Facebook)
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-stone-200 text-sm">
            <thead className="bg-stone-50 text-xs font-semibold text-stone-600">
              <tr>
                <th className="px-5 py-3 text-left">ช่องทาง (Channel)</th>
                <th className="px-5 py-3 text-right">จำนวนขายสุทธิ</th>
                <th className="px-5 py-3 text-right">ต้นทุนขายรวม (COGS)</th>
                <th className="px-5 py-3 text-right">
                  ประมาณการยอดขาย
                  <span className="block text-[10px] font-normal text-stone-400">
                    (ยังไม่หักค่าธรรมเนียม)
                  </span>
                </th>
                <th className="px-5 py-3 text-right">รอระบุต้นทุน / รอจับคู่สี</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 bg-white">
              {loading && !summary ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-stone-500">
                    กำลังโหลดข้อมูล...
                  </td>
                </tr>
              ) : !summary || summary.by_channel.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-stone-500">
                    ไม่พบข้อมูลยอดขายตามตัวกรองที่เลือก
                  </td>
                </tr>
              ) : (
                summary.by_channel.map((row) => (
                  <tr key={row.channel} className="hover:bg-stone-50/70">
                    <td className="px-5 py-3 font-medium text-stone-900">
                      {row.channel}
                    </td>
                    <td className="px-5 py-3 text-right font-medium text-stone-900 tabular-nums">
                      {formatUnits(row.net_units_sold)}
                    </td>
                    <td className="px-5 py-3 text-right font-semibold text-stone-900 tabular-nums">
                      {formatThb(row.cogs)}
                    </td>
                    <td className="px-5 py-3 text-right text-stone-700 tabular-nums">
                      {formatThb(row.estimated_revenue)}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums">
                      {row.unresolved_cost_lines === 0 &&
                      row.unmatched_color_units === 0 ? (
                        <span className="text-xs text-stone-400">ครบถ้วน</span>
                      ) : (
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          {row.unresolved_cost_lines > 0 && (
                            <span className="rounded bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">
                              ต้นทุน {formatUnits(row.unresolved_cost_lines)} รายการ
                            </span>
                          )}
                          {row.unmatched_color_units > 0 && (
                            <span className="rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                              สี {formatUnits(row.unmatched_color_units)} ตัว
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {summary && summary.by_channel.length > 0 && (
              <tfoot className="border-t border-stone-200 bg-stone-50 font-semibold text-stone-900">
                <tr>
                  <td className="px-5 py-3">รวมทั้งหมด</td>
                  <td className="px-5 py-3 text-right tabular-nums">
                    {formatUnits(summary.net_units_sold)}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">
                    {formatThb(summary.total_cogs)}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">
                    {formatThb(summary.total_estimated_revenue)}
                  </td>
                  <td className="px-5 py-3 text-right text-xs font-normal text-stone-500 tabular-nums">
                    {summary.unresolved_cost_lines > 0 ||
                    summary.unmatched_color_units > 0
                      ? `ต้นทุน ${formatUnits(summary.unresolved_cost_lines)} / สี ${formatUnits(summary.unmatched_color_units)}`
                      : 'ครบถ้วน'}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      {/* Breakdown by Product */}
      <section className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-5 py-3.5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900">
              <Package className="h-4 w-4 text-stone-600" />
              สรุปตามสินค้า (By Product)
            </h2>
            <p className="text-xs text-stone-500">
              จัดกลุ่มตาม Product (รหัสสินค้า + ลาย) เรียงตามต้นทุนขายรวมสูงสุด
            </p>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <input
              type="text"
              value={productQuery}
              onChange={(e) => setProductQuery(e.target.value)}
              placeholder="ค้นหารหัสสินค้า, ลาย, ชื่อ..."
              className="w-full rounded-lg border border-stone-300 bg-white py-1.5 pr-3 pl-9 text-sm text-stone-900 placeholder:text-stone-400 focus:border-stone-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-stone-200 text-sm">
            <thead className="bg-stone-50 text-xs font-semibold text-stone-600">
              <tr>
                <th className="px-5 py-3 text-left">รหัสสินค้า</th>
                <th className="px-5 py-3 text-left">ลาย (Pattern)</th>
                <th className="px-5 py-3 text-left">ชื่อสินค้า</th>
                <th className="px-5 py-3 text-right">จำนวนขายสุทธิ</th>
                <th className="px-5 py-3 text-right">ต้นทุนขาย (COGS)</th>
                <th className="px-5 py-3 text-right">ประมาณการยอดขาย</th>
                <th className="px-5 py-3 text-right">ยังไม่ทราบต้นทุน</th>
                <th className="px-5 py-3 text-right">ยังไม่จับคู่สี</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 bg-white">
              {loading && !summary ? (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-stone-500">
                    กำลังโหลดข้อมูล...
                  </td>
                </tr>
              ) : filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-stone-500">
                    ไม่พบรายการสินค้าที่ตรงกับตัวกรอง
                  </td>
                </tr>
              ) : (
                filteredProducts.map((row, idx) => (
                  <tr
                    key={`${row.product_id ?? 'unresolved'}-${row.product_code ?? 'none'}-${row.pattern}-${idx}`}
                    className="hover:bg-stone-50/70"
                  >
                    <td className="px-5 py-3 font-mono font-medium text-stone-900">
                      {row.product_code ?? (
                        <span className="font-sans text-xs text-rose-600">
                          ไม่มีรหัส
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-stone-700">
                      <span className="inline-flex rounded-md bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700">
                        {formatPatternLabel(row.pattern)}
                      </span>
                    </td>
                    <td className="max-w-xs truncate px-5 py-3 text-stone-700" title={row.product_name}>
                      {row.product_name}
                    </td>
                    <td className="px-5 py-3 text-right font-medium text-stone-900 tabular-nums">
                      {formatUnits(row.net_units_sold)}
                    </td>
                    <td className="px-5 py-3 text-right font-semibold text-stone-900 tabular-nums">
                      {formatThb(row.cogs)}
                    </td>
                    <td className="px-5 py-3 text-right text-stone-700 tabular-nums">
                      {formatThb(row.estimated_revenue)}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums">
                      {row.unresolved_cost_lines > 0 ? (
                        <span className="rounded bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">
                          {formatUnits(row.unresolved_cost_lines)} รายการ
                        </span>
                      ) : (
                        <span className="text-stone-400">0</span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right tabular-nums">
                      {row.unmatched_color_units > 0 ? (
                        <span className="rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                          {formatUnits(row.unmatched_color_units)} ตัว
                        </span>
                      ) : (
                        <span className="text-stone-400">0</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
