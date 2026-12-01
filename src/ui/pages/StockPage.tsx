import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Boxes,
  History,
  Plus,
  Search,
} from 'lucide-react';
import {
  dbClient,
  listChannels,
  listCurrentStock,
  listManualMovements,
  listStockLedger,
  listUnallocatedColorWarnings,
  recordStockMovement,
  voidStockMovement,
  type CurrentStockRow,
  type MovementType,
  type StockLedgerEntryRow,
  type StockMovementRow,
  type UnallocatedColorWarning,
} from '../../db';
import {
  Badge,
  Card,
  Drawer,
  EmptyState,
  MetricCard,
  Modal,
  PageHeader,
  SkuThumbnail,
  currentDatetimeLocal,
  formatDateTime,
  formatUnits,
  getErrorMessage,
  normalizeDatetimeLocalToIso,
} from '../components';

export interface StockPageProps {
  onDataChanged?: () => void;
}

const MOVEMENT_TYPE_OPTIONS: Array<{
  value: MovementType;
  label: string;
  signLabel: string;
  description: string;
}> = [
  {
    value: 'ยกมา',
    label: 'ยกมา (Opening Balance)',
    signLabel: '+ ยอดตั้งต้น',
    description: 'ตั้งยอดตรวจนับจริง ณ วันเวลาที่เลือก (เป็นจุดเริ่มต้นคำนวณ)',
  },
  {
    value: 'ผลิต',
    label: 'ผลิต (เข้าสต็อก)',
    signLabel: '+ เพิ่มสต็อก',
    description: 'รับสินค้าที่ผลิตเสร็จเข้าคลัง',
  },
  {
    value: 'ขาย',
    label: 'ขาย (ขายตรง / แชท)',
    signLabel: '- ตัดสต็อก',
    description: 'บันทึกการขายนอกระบบไฟล์ เช่น Facebook แชท (ต้องระบุช่องทาง)',
  },
  {
    value: 'คืน',
    label: 'คืน (ลูกค้าคืนสินค้า)',
    signLabel: '+ เพิ่มสต็อก',
    description: 'รับคืนสินค้าเข้าคลังด้วยตนเอง',
  },
  {
    value: 'ปรับเพิ่ม',
    label: 'ปรับเพิ่ม (+)',
    signLabel: '+ เพิ่มสต็อก',
    description: 'ปรับยอดสต็อกเพิ่มขึ้นจากการตรวจนับ',
  },
  {
    value: 'ปรับลด',
    label: 'ปรับลด (-)',
    signLabel: '- ตัดสต็อก',
    description: 'ปรับยอดสต็อกลดลง (ชำรุด / สูญหาย / นับขาด)',
  },
];

function getStockStatusBadge(row: CurrentStockRow): {
  label: string;
  variant: 'danger' | 'warning' | 'success';
} {
  if (row.current_stock < 0) {
    return { label: 'ติดลบ', variant: 'danger' };
  }
  if (row.current_stock <= row.low_stock_threshold) {
    return { label: 'ใกล้หมด', variant: 'warning' };
  }
  return { label: 'ปกติ', variant: 'success' };
}

function mapStockMovementError(error: unknown): string {
  const message = getErrorMessage(error);
  if (/Duplicate Opening Balance/i.test(message)) {
    return "มีรายการ 'ยกมา' ที่ยังไม่ถูกยกเลิกของสีสินค้านี้อยู่แล้ว ณ วันเวลาเดียวกัน กรุณาเปลี่ยนวันเวลา หรือยกเลิกรายการเดิมในประวัติก่อนบันทึกใหม่";
  }
  if (/channel is required/i.test(message)) {
    return "กรุณาระบุช่องทางการขาย (Channel) เมื่อบันทึกประเภท 'ขาย'";
  }
  if (/positive integer/i.test(message)) {
    return 'จำนวน (Quantity) ต้องเป็นจำนวนเต็มบวกมากกว่า 0';
  }
  return message;
}

interface MovementFormState {
  stock_sku_id: string;
  movement_type: MovementType;
  quantity: string;
  channel: string;
  occurred_at: string;
  note: string;
}

export function StockPage({ onDataChanged }: StockPageProps) {
  const [stockRows, setStockRows] = useState<CurrentStockRow[]>([]);
  const [warnings, setWarnings] = useState<UnallocatedColorWarning[]>([]);
  const [channels, setChannels] = useState<string[]>(['Facebook', 'Shopee', 'TikTok']);
  const [appDataDir, setAppDataDir] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'negative'>('all');
  const [showInactive, setShowInactive] = useState(false);

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Record Movement modal
  const [movementModalOpen, setMovementModalOpen] = useState(false);
  const [movementForm, setMovementForm] = useState<MovementFormState>({
    stock_sku_id: '',
    movement_type: 'ผลิต',
    quantity: '1',
    channel: '',
    occurred_at: currentDatetimeLocal(),
    note: '',
  });
  const [movementSaving, setMovementSaving] = useState(false);
  const [movementError, setMovementError] = useState<string | null>(null);

  // Per-SKU Ledger Drawer
  const [drawerSku, setDrawerSku] = useState<CurrentStockRow | null>(null);
  const [ledgerEntries, setLedgerEntries] = useState<StockLedgerEntryRow[]>([]);
  const [manualMovements, setManualMovements] = useState<StockMovementRow[]>([]);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [showVoidedInDrawer, setShowVoidedInDrawer] = useState(false);

  // Void movement prompt modal
  const [voidTarget, setVoidTarget] = useState<StockMovementRow | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidSaving, setVoidSaving] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);

  const loadStockData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [rows, warnList, chList, dir] = await Promise.all([
        listCurrentStock(),
        listUnallocatedColorWarnings(),
        listChannels(),
        dbClient.getAppDataDir().catch(() => null),
      ]);
      setStockRows(rows);
      setWarnings(warnList);
      setChannels(chList);
      setAppDataDir(dir);
    } catch (err) {
      setLoadError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStockData();
  }, [loadStockData]);

  const loadDrawerHistory = useCallback(async (stockSkuId: number) => {
    setDrawerLoading(true);
    setDrawerError(null);
    try {
      const [ledger, manual] = await Promise.all([
        listStockLedger(stockSkuId, 300),
        listManualMovements(stockSkuId, true),
      ]);
      setLedgerEntries(ledger);
      setManualMovements(manual);
    } catch (err) {
      setDrawerError(getErrorMessage(err));
    } finally {
      setDrawerLoading(false);
    }
  }, []);

  function openDrawerForSku(row: CurrentStockRow) {
    setDrawerSku(row);
    setShowVoidedInDrawer(false);
    void loadDrawerHistory(row.stock_sku_id);
  }

  const defaultSaleChannel = useMemo(() => {
    return channels.includes('Facebook') ? 'Facebook' : (channels[0] ?? 'Facebook');
  }, [channels]);

  function openMovementModal(preselectedSku?: CurrentStockRow) {
    const firstActive =
      preselectedSku ??
      stockRows.find((r) => r.status === 'active' && r.product_status === 'active') ??
      stockRows[0];

    setMovementForm({
      stock_sku_id: firstActive ? String(firstActive.stock_sku_id) : '',
      movement_type: 'ผลิต',
      quantity: '1',
      channel: '',
      occurred_at: currentDatetimeLocal(),
      note: '',
    });
    setMovementError(null);
    setMovementModalOpen(true);
  }

  function handleMovementTypeChange(nextType: MovementType) {
    setMovementForm((prev) => ({
      ...prev,
      movement_type: nextType,
      channel:
        nextType === 'ขาย'
          ? prev.channel || defaultSaleChannel
          : prev.movement_type === 'ขาย'
            ? ''
            : prev.channel,
    }));
  }

  async function handleSubmitMovement(event: React.FormEvent) {
    event.preventDefault();
    setMovementError(null);

    const stockSkuId = Number(movementForm.stock_sku_id);
    if (!Number.isInteger(stockSkuId) || stockSkuId <= 0) {
      setMovementError('กรุณาเลือกสินค้าและสี (Stock SKU)');
      return;
    }

    const qtyRaw = movementForm.quantity.trim();
    const qtyNum = Number(qtyRaw);
    if (!qtyRaw || !Number.isInteger(qtyNum) || qtyNum <= 0) {
      setMovementError('จำนวนต้องเป็นจำนวนเต็มบวกมากกว่า 0');
      return;
    }

    if (movementForm.movement_type === 'ขาย' && !movementForm.channel.trim()) {
      setMovementError("กรุณาเลือกช่องทางขาย (Channel) สำหรับประเภท 'ขาย'");
      return;
    }

    if (!movementForm.occurred_at.trim()) {
      setMovementError('กรุณาระบุวันและเวลาที่เกิดรายการ');
      return;
    }

    const occurredAtIso = normalizeDatetimeLocalToIso(movementForm.occurred_at);

    setMovementSaving(true);
    try {
      await recordStockMovement({
        stock_sku_id: stockSkuId,
        movement_type: movementForm.movement_type,
        quantity: qtyNum,
        channel: movementForm.channel.trim() || null,
        occurred_at: occurredAtIso,
        note: movementForm.note,
      });

      setMovementModalOpen(false);
      setFeedback({
        type: 'success',
        text: `บันทึกความเคลื่อนไหว '${movementForm.movement_type}' จำนวน ${formatUnits(qtyNum)} ชิ้นเรียบร้อยแล้ว`,
      });

      await loadStockData();
      if (drawerSku && drawerSku.stock_sku_id === stockSkuId) {
        await loadDrawerHistory(stockSkuId);
      }
      onDataChanged?.();
    } catch (err) {
      setMovementError(mapStockMovementError(err));
    } finally {
      setMovementSaving(false);
    }
  }

  async function handleConfirmVoid(event: React.FormEvent) {
    event.preventDefault();
    if (!voidTarget) return;

    setVoidError(null);
    setVoidSaving(true);
    try {
      await voidStockMovement(
        voidTarget.id,
        voidReason.trim() || 'ยกเลิกรายการที่บันทึกผิดพลาด',
      );
      setVoidTarget(null);
      setVoidReason('');
      setFeedback({
        type: 'success',
        text: `ยกเลิกรายการ '${voidTarget.movement_type}' จำนวน ${formatUnits(voidTarget.quantity)} ชิ้นเรียบร้อยแล้ว`,
      });

      await loadStockData();
      if (drawerSku) {
        await loadDrawerHistory(drawerSku.stock_sku_id);
      }
      onDataChanged?.();
    } catch (err) {
      setVoidError(getErrorMessage(err));
    } finally {
      setVoidSaving(false);
    }
  }

  const activeRows = useMemo(() => {
    return stockRows.filter(
      (r) => showInactive || (r.status === 'active' && r.product_status === 'active'),
    );
  }, [stockRows, showInactive]);

  const metrics = useMemo(() => {
    let negativeCount = 0;
    let lowCount = 0;
    for (const r of activeRows) {
      if (r.current_stock < 0) {
        negativeCount += 1;
      } else if (r.current_stock <= r.low_stock_threshold) {
        lowCount += 1;
      }
    }
    const unallocatedTotal = warnings.reduce(
      (sum, w) => sum + w.unallocated_units,
      0,
    );
    return {
      totalSkus: activeRows.length,
      negativeCount,
      lowCount,
      unallocatedTotal,
    };
  }, [activeRows, warnings]);

  const filteredStockRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeRows.filter((row) => {
      if (stockFilter === 'negative' && row.current_stock >= 0) {
        return false;
      }
      if (
        stockFilter === 'low' &&
        row.current_stock > row.low_stock_threshold
      ) {
        return false;
      }
      if (!q) return true;
      return (
        row.product_code.toLowerCase().includes(q) ||
        row.pattern.toLowerCase().includes(q) ||
        row.product_name.toLowerCase().includes(q) ||
        row.color.toLowerCase().includes(q) ||
        row.note.toLowerCase().includes(q)
      );
    });
  }, [activeRows, stockFilter, searchQuery]);

  // Keep drawer header synchronized with latest current_stock after movements/voids
  const syncedDrawerSku = useMemo(() => {
    if (!drawerSku) return null;
    return (
      stockRows.find((r) => r.stock_sku_id === drawerSku.stock_sku_id) ??
      drawerSku
    );
  }, [drawerSku, stockRows]);

  const manualMovementById = useMemo(() => {
    const map = new Map<number, StockMovementRow>();
    for (const m of manualMovements) {
      map.set(m.id, m);
    }
    return map;
  }, [manualMovements]);

  const voidedMovements = useMemo(
    () => manualMovements.filter((m) => m.voided_at !== null),
    [manualMovements],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="สต็อกและความเคลื่อนไหว"
        subtitle="ติดตามยอดคงเหลือรายสี (Current Stock) คำนวณจากยอดยกมาล่าสุด + ความเคลื่อนไหว + ยอดขายที่กระทบสต็อก"
        actions={
          <button
            type="button"
            onClick={() => openMovementModal()}
            disabled={stockRows.length === 0}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-slate-800 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            บันทึกความเคลื่อนไหว
          </button>
        }
      />

      {feedback && (
        <div
          className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs underline opacity-80 hover:opacity-100"
          >
            ปิด
          </button>
        </div>
      )}

      {loadError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          ไม่สามารถโหลดข้อมูลสต็อกได้: {loadError}
        </div>
      )}

      {/* Unallocated Color Sold Units Warning Banner (PRD A7 / G6) */}
      {warnings.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 shadow-xs">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold">
                  พบยอดขายที่ยังไม่ได้ระบุสี (Unallocated Color Sold Units)
                </h2>
                <Badge variant="warning">
                  รวม {formatUnits(metrics.unallocatedTotal)} ชิ้น
                </Badge>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-amber-900">
                รายการขายจากไฟล์นำเข้าที่กระทบสต็อกเหล่านี้จับคู่สินค้าแล้ว (นับต้นทุน COGS แล้ว)
                แต่ยังไม่สามารถระบุสี (Stock SKU) จึงยังไม่ถูกตัดออกจากยอดสต็อกรายสี
                กรุณาไปจับคู่สีที่หน้า &quot;รายการรอตรวจสอบ&quot;
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {warnings.map((w) => (
                  <div
                    key={w.product_id}
                    className="inline-flex items-center gap-2 rounded-lg border border-amber-200 bg-white px-2.5 py-1 text-xs text-slate-800"
                  >
                    <span className="tabular-nums font-semibold">
                      {w.product_code}
                    </span>
                    <span className="text-slate-500">({w.pattern})</span>
                    {w.product_name && (
                      <span className="max-w-36 truncate text-slate-600">
                        {w.product_name}
                      </span>
                    )}
                    <span className="tabular-nums font-semibold text-amber-800">
                      {formatUnits(w.unallocated_units)} ชิ้น ({w.line_count}{' '}
                      รายการ)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          label="รายการสี (Stock SKU)"
          value={formatUnits(metrics.totalSkus)}
          subtitle={showInactive ? 'รวมรายการที่ปิดใช้งาน' : 'เฉพาะที่ใช้งานอยู่'}
          icon={<Boxes className="h-4 w-4" />}
        />
        <MetricCard
          label="สต็อกใกล้หมด (≤ จุดเตือน)"
          value={formatUnits(metrics.lowCount)}
          tone={metrics.lowCount > 0 ? 'warning' : 'default'}
          subtitle="ควรวางแผนผลิตเพิ่ม"
        />
        <MetricCard
          label="สต็อกติดลบ (< 0)"
          value={formatUnits(metrics.negativeCount)}
          tone={metrics.negativeCount > 0 ? 'danger' : 'default'}
          subtitle="อาจขาดยอดผลิตหรือยังไม่ได้ตั้งยกมา"
        />
        <MetricCard
          label="ยอดขายรอระบุสี"
          value={formatUnits(metrics.unallocatedTotal)}
          tone={metrics.unallocatedTotal > 0 ? 'warning' : 'default'}
          subtitle="หน่วยที่รอจับคู่สีเพื่อตัดสต็อก"
        />
      </div>

      <Card padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-64 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ค้นหา Product Code, ลาย, ชื่อสินค้า หรือสี..."
              className="w-full rounded-lg border border-stone-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-lg border border-stone-300 bg-stone-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setStockFilter('all')}
                className={`rounded-md px-3 py-1.5 font-medium transition ${
                  stockFilter === 'all'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                ทั้งหมด
              </button>
              <button
                type="button"
                onClick={() => setStockFilter('low')}
                className={`rounded-md px-3 py-1.5 font-medium transition ${
                  stockFilter === 'low'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                ใกล้หมด / ติดลบ
              </button>
              <button
                type="button"
                onClick={() => setStockFilter('negative')}
                className={`rounded-md px-3 py-1.5 font-medium transition ${
                  stockFilter === 'negative'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                เฉพาะติดลบ
              </button>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
                className="rounded border-stone-300"
              />
              แสดงรายการที่ปิดใช้งาน
            </label>
          </div>
        </div>
      </Card>

      {loading ? (
        <Card>
          <div className="py-12 text-center text-sm text-slate-500">
            กำลังโหลดข้อมูลสต็อก...
          </div>
        </Card>
      ) : filteredStockRows.length === 0 ? (
        <EmptyState
          icon={<Boxes className="h-5 w-5" />}
          title={
            stockRows.length === 0
              ? 'ยังไม่มีสีสินค้า (Stock SKU) ในระบบ'
              : 'ไม่พบรายการสต็อกที่ตรงกับตัวกรอง'
          }
          description={
            stockRows.length === 0
              ? 'เพิ่มสินค้าและสีสินค้าที่หน้า "รายการสินค้าและรูปภาพ" ก่อนเริ่มบันทึกยอดยกมาและสต็อก'
              : 'ลองเปลี่ยนคำค้นหาหรือตัวกรองสถานะสต็อก'
          }
        />
      ) : (
        <Card padding="none" className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50/80 text-xs font-medium text-slate-500">
                  <th className="px-4 py-3">สินค้า / สี</th>
                  <th className="px-4 py-3 text-right">คงเหลือ (Current Stock)</th>
                  <th className="px-4 py-3 text-right">จุดเตือนต่ำกว่า</th>
                  <th className="px-4 py-3">ยอดยกมาล่าสุด (Anchor)</th>
                  <th className="px-4 py-3">สถานะสต็อก</th>
                  <th className="px-4 py-3 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200">
                {filteredStockRows.map((row) => {
                  const statusInfo = getStockStatusBadge(row);

                  return (
                    <tr
                      key={row.stock_sku_id}
                      className="transition hover:bg-stone-50/80"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <SkuThumbnail
                            imageRelPath={row.image_rel_path}
                            appDataDir={appDataDir}
                            alt={`${row.product_code} ${row.pattern} ${row.color}`}
                            size="md"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="tabular-nums font-semibold text-slate-900">
                                {row.product_code}
                              </span>
                              <Badge
                                variant={
                                  row.pattern === '(none)' ? 'neutral' : 'info'
                                }
                              >
                                {row.pattern}
                              </Badge>
                              <span className="font-medium text-slate-800">
                                สี{row.color}
                              </span>
                              {(row.status === 'inactive' ||
                                row.product_status === 'inactive') && (
                                <Badge variant="neutral">ปิดใช้งาน</Badge>
                              )}
                            </div>
                            {row.product_name && (
                              <div className="mt-0.5 truncate text-xs text-slate-500">
                                {row.product_name}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="tabular-nums px-4 py-3 text-right text-base font-semibold text-slate-900">
                        <span
                          className={
                            row.current_stock < 0
                              ? 'text-rose-700'
                              : row.current_stock <= row.low_stock_threshold
                                ? 'text-amber-800'
                                : 'text-slate-900'
                          }
                        >
                          {formatUnits(row.current_stock)}
                        </span>
                      </td>
                      <td className="tabular-nums px-4 py-3 text-right text-slate-600">
                        ≤ {formatUnits(row.low_stock_threshold)}
                      </td>
                      <td className="tabular-nums px-4 py-3 text-xs text-slate-600">
                        {row.last_opening_at ? (
                          formatDateTime(row.last_opening_at)
                        ) : (
                          <span className="text-slate-400">ยังไม่มียกมา</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={statusInfo.variant}>
                          {statusInfo.label}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openMovementModal(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-stone-100"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            บันทึก
                          </button>
                          <button
                            type="button"
                            onClick={() => openDrawerForSku(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-stone-100"
                          >
                            <History className="h-3.5 w-3.5" />
                            ประวัติ
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Record Stock Movement Modal */}
      <Modal
        open={movementModalOpen}
        onClose={() => !movementSaving && setMovementModalOpen(false)}
        title="บันทึกความเคลื่อนไหวสต็อก"
        subtitle="บันทึกแบบ Append-only Ledger (หากบันทึกผิดสามารถกดยกเลิก/Void ในหน้าประวัติ)"
        closeDisabled={movementSaving}
      >
        <form
          onSubmit={(e) => void handleSubmitMovement(e)}
          className="space-y-4"
        >
          {movementError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-800">
              {movementError}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              สินค้าและสี (Stock SKU) <span className="text-rose-600">*</span>
            </label>
            <select
              value={movementForm.stock_sku_id}
              onChange={(e) =>
                setMovementForm((prev) => ({
                  ...prev,
                  stock_sku_id: e.target.value,
                }))
              }
              className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
              required
            >
              <option value="" disabled>
                -- เลือกสินค้าและสี --
              </option>
              {stockRows.map((row) => (
                <option key={row.stock_sku_id} value={row.stock_sku_id}>
                  {row.product_code} ({row.pattern}) — สี{row.color}
                  {row.product_name ? ` [${row.product_name}]` : ''} (คงเหลือ:{' '}
                  {row.current_stock})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">
              ประเภทความเคลื่อนไหว (Movement Type){' '}
              <span className="text-rose-600">*</span>
            </label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {MOVEMENT_TYPE_OPTIONS.map((opt) => {
                const selected = movementForm.movement_type === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleMovementTypeChange(opt.value)}
                    className={`rounded-lg border px-3 py-2 text-left transition ${
                      selected
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-stone-300 bg-white text-slate-800 hover:bg-stone-50'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.value}</div>
                    <div
                      className={`mt-0.5 text-[11px] ${
                        selected ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {opt.signLabel}
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              {
                MOVEMENT_TYPE_OPTIONS.find(
                  (o) => o.value === movementForm.movement_type,
                )?.description
              }
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                จำนวน (จำนวนเต็มบวก) <span className="text-rose-600">*</span>
              </label>
              <input
                type="number"
                min="1"
                step="1"
                value={movementForm.quantity}
                onChange={(e) =>
                  setMovementForm((prev) => ({
                    ...prev,
                    quantity: e.target.value,
                  }))
                }
                className="tabular-nums w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                ช่องทาง (Channel){' '}
                {movementForm.movement_type === 'ขาย' && (
                  <span className="text-rose-600">*</span>
                )}
              </label>
              <select
                value={movementForm.channel}
                onChange={(e) =>
                  setMovementForm((prev) => ({
                    ...prev,
                    channel: e.target.value,
                  }))
                }
                required={movementForm.movement_type === 'ขาย'}
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
              >
                {movementForm.movement_type !== 'ขาย' && (
                  <option value="">— ไม่ระบุช่องทาง —</option>
                )}
                {channels.map((ch) => (
                  <option key={ch} value={ch}>
                    {ch}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              วันเวลาที่เกิดรายการ (Occurred At){' '}
              <span className="text-rose-600">*</span>
            </label>
            <input
              type="datetime-local"
              value={movementForm.occurred_at}
              onChange={(e) =>
                setMovementForm((prev) => ({
                  ...prev,
                  occurred_at: e.target.value,
                }))
              }
              className="tabular-nums w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
              required
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              หมายเหตุ
            </label>
            <textarea
              rows={2}
              value={movementForm.note}
              onChange={(e) =>
                setMovementForm((prev) => ({ ...prev, note: e.target.value }))
              }
              placeholder="เช่น นับสต็อกจริงต้นเดือน / ขายลูกค้าแชท Facebook"
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2.5 border-t border-stone-200 pt-4">
            <button
              type="button"
              onClick={() => setMovementModalOpen(false)}
              disabled={movementSaving}
              className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-stone-100 disabled:opacity-50"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={movementSaving}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {movementSaving ? 'กำลังบันทึก...' : 'บันทึกรายการ'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Per-SKU Ledger History Drawer */}
      <Drawer
        open={syncedDrawerSku !== null}
        onClose={() => setDrawerSku(null)}
        title={
          syncedDrawerSku
            ? `ประวัติความเคลื่อนไหว: ${syncedDrawerSku.product_code} (${syncedDrawerSku.pattern}) — สี${syncedDrawerSku.color}`
            : ''
        }
        subtitle={
          syncedDrawerSku?.product_name
            ? syncedDrawerSku.product_name
            : undefined
        }
        footer={
          syncedDrawerSku && (
            <div className="flex items-center justify-between">
              <div className="text-xs text-slate-500">
                จุดเริ่มต้นคำนวณ (ยกมาล่าสุด):{' '}
                <span className="tabular-nums font-medium text-slate-700">
                  {syncedDrawerSku.last_opening_at
                    ? formatDateTime(syncedDrawerSku.last_opening_at)
                    : 'ยังไม่มี (รวมทุกรายการ)'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => openMovementModal(syncedDrawerSku)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" />
                บันทึกความเคลื่อนไหวเพิ่ม
              </button>
            </div>
          )
        }
      >
        {syncedDrawerSku && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-stone-200 bg-stone-50 p-3.5">
              <div className="flex items-center gap-3">
                <SkuThumbnail
                  imageRelPath={syncedDrawerSku.image_rel_path}
                  appDataDir={appDataDir}
                  alt={`${syncedDrawerSku.product_code} ${syncedDrawerSku.color}`}
                  size="lg"
                />
                <div>
                  <div className="text-xs text-slate-500">สต็อกคงเหลือปัจจุบัน</div>
                  <div className="tabular-nums text-2xl font-semibold text-slate-900">
                    {formatUnits(syncedDrawerSku.current_stock)} ชิ้น
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Badge variant={getStockStatusBadge(syncedDrawerSku).variant}>
                  {getStockStatusBadge(syncedDrawerSku).label}
                </Badge>
                <span className="tabular-nums text-xs text-slate-500">
                  จุดเตือน ≤ {syncedDrawerSku.low_stock_threshold}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-medium text-slate-600">
                แสดงรายการบันทึกเองและยอดขายจาก Marketplace ({ledgerEntries.length}{' '}
                รายการที่มีผล)
              </div>
              {voidedMovements.length > 0 && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={showVoidedInDrawer}
                    onChange={(e) => setShowVoidedInDrawer(e.target.checked)}
                    className="rounded border-stone-300"
                  />
                  แสดงรายการที่ยกเลิกแล้ว ({voidedMovements.length})
                </label>
              )}
            </div>

            {drawerError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                ไม่สามารถโหลดประวัติได้: {drawerError}
              </div>
            )}

            {drawerLoading ? (
              <div className="py-10 text-center text-sm text-slate-500">
                กำลังโหลดประวัติความเคลื่อนไหว...
              </div>
            ) : ledgerEntries.length === 0 &&
              (!showVoidedInDrawer || voidedMovements.length === 0) ? (
              <EmptyState
                icon={<History className="h-5 w-5" />}
                title="ยังไม่มีประวัติความเคลื่อนไหว"
                description="เริ่มบันทึกยอดยกมา ผลิต หรือนำเข้าไฟล์ขายเพื่อดูความเคลื่อนไหวของสีนี้"
              />
            ) : (
              <div className="space-y-2">
                {ledgerEntries.map((entry) => {
                  const manualRow =
                    entry.source_type === 'manual'
                      ? manualMovementById.get(entry.source_id)
                      : undefined;
                  const isBeforeAnchor =
                    syncedDrawerSku.last_opening_at !== null &&
                    entry.occurred_at < syncedDrawerSku.last_opening_at;

                  return (
                    <div
                      key={`${entry.source_type}-${entry.source_id}`}
                      className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3 ${
                        isBeforeAnchor
                          ? 'border-stone-200 bg-stone-50/60 opacity-70'
                          : 'border-stone-200 bg-white'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            variant={
                              entry.movement_type === 'ยกมา'
                                ? 'info'
                                : entry.signed_qty >= 0
                                  ? 'success'
                                  : 'neutral'
                            }
                          >
                            {entry.movement_type}
                          </Badge>
                          <Badge
                            variant={
                              entry.source_type === 'marketplace'
                                ? 'info'
                                : 'neutral'
                            }
                          >
                            {entry.source_type === 'marketplace'
                              ? `Marketplace${entry.channel ? `: ${entry.channel}` : ''}`
                              : `บันทึกเอง${entry.channel ? `: ${entry.channel}` : ''}`}
                          </Badge>
                          {isBeforeAnchor && (
                            <Badge variant="neutral">ก่อนยกมาล่าสุด</Badge>
                          )}
                        </div>

                        <div className="tabular-nums text-xs text-slate-500">
                          วันเวลา: {formatDateTime(entry.occurred_at)}
                        </div>

                        {entry.note && (
                          <div className="text-xs text-slate-700">
                            {entry.source_type === 'marketplace'
                              ? `Order ID: ${entry.note}`
                              : entry.note}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-3">
                        <span
                          className={`tabular-nums text-sm font-semibold ${
                            entry.signed_qty >= 0
                              ? 'text-emerald-700'
                              : 'text-rose-700'
                          }`}
                        >
                          {entry.signed_qty > 0
                            ? `+${formatUnits(entry.signed_qty)}`
                            : formatUnits(entry.signed_qty)}
                        </span>

                        {manualRow && manualRow.voided_at === null && (
                          <button
                            type="button"
                            onClick={() => {
                              setVoidTarget(manualRow);
                              setVoidReason('');
                              setVoidError(null);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 transition hover:bg-rose-100"
                          >
                            <Ban className="h-3 w-3" />
                            ยกเลิก
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {showVoidedInDrawer && voidedMovements.length > 0 && (
                  <div className="pt-3">
                    <div className="mb-2 text-xs font-semibold text-slate-500">
                      รายการที่ถูกยกเลิก (Voided — ไม่นำมาคำนวณสต็อก)
                    </div>
                    <div className="space-y-2">
                      {voidedMovements.map((m) => (
                        <div
                          key={`voided-${m.id}`}
                          className="flex items-start justify-between gap-3 rounded-xl border border-stone-200 bg-stone-100/80 p-3 opacity-75"
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="danger">ยกเลิกแล้ว</Badge>
                              <span className="text-xs font-medium text-slate-700 line-through">
                                {m.movement_type}
                                {m.channel ? ` (${m.channel})` : ''}
                              </span>
                            </div>
                            <div className="tabular-nums text-xs text-slate-500">
                              วันเวลา: {formatDateTime(m.occurred_at)} · ยกเลิกเมื่อ:{' '}
                              {formatDateTime(m.voided_at)}
                            </div>
                            {m.void_reason && (
                              <div className="text-xs text-rose-700">
                                เหตุผล: {m.void_reason}
                              </div>
                            )}
                            {m.note && (
                              <div className="text-xs text-slate-500">
                                หมายเหตุเดิม: {m.note}
                              </div>
                            )}
                          </div>
                          <span className="tabular-nums text-sm font-medium text-slate-500 line-through">
                            {m.sign > 0
                              ? `+${formatUnits(m.quantity)}`
                              : formatUnits(-m.quantity)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Drawer>

      {/* Soft-Void Movement Reason Modal */}
      <Modal
        open={voidTarget !== null}
        onClose={() => !voidSaving && setVoidTarget(null)}
        title="ยืนยันการยกเลิกรายการสต็อก (Void)"
        subtitle="การยกเลิกจะไม่ลบประวัติทิ้ง แต่จะไม่นำรายการนี้ไปคำนวณในยอดคงเหลือ"
        maxWidth="sm"
        closeDisabled={voidSaving}
      >
        {voidTarget && (
          <form onSubmit={(e) => void handleConfirmVoid(e)} className="space-y-4">
            {voidError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {voidError}
              </div>
            )}

            <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 text-xs text-slate-700">
              <div>
                ประเภท: <strong>{voidTarget.movement_type}</strong> · จำนวน:{' '}
                <strong className="tabular-nums">
                  {formatUnits(voidTarget.quantity)} ชิ้น
                </strong>
              </div>
              <div className="tabular-nums mt-1 text-slate-500">
                วันเวลา: {formatDateTime(voidTarget.occurred_at)}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                เหตุผลในการยกเลิก
              </label>
              <input
                type="text"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="เช่น ลงรหัสสีผิด / นับจำนวนผิด"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
                autoFocus
              />
            </div>

            <div className="flex justify-end gap-2.5 border-t border-stone-200 pt-3">
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                disabled={voidSaving}
                className="rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-stone-100 disabled:opacity-50"
              >
                ปิด
              </button>
              <button
                type="submit"
                disabled={voidSaving}
                className="rounded-lg bg-rose-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {voidSaving ? 'กำลังยกเลิก...' : 'ยืนยันยกเลิกรายการ'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
