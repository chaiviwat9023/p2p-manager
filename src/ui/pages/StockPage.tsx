import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Ban,
  Boxes,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  History,
  Info,
  Layers,
  List,
  Plus,
  Search,
  ShoppingBag,
  User,
} from 'lucide-react';
import {
  isApiClientError,
  listChannels,
  listCurrentStock,
  listStockMovements,
  recordStockMovement,
  voidStockMovement,
  type CurrentStockRow,
  type MovementType,
  type StockLedgerEntryRow,
} from '../../api/client';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import {
  Badge,
  Card,
  Drawer,
  EmptyState,
  MetricCard,
  Modal,
  PageHeader,
  SegmentedControl,
  SkuCodePill,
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

type StockViewMode = 'grouped' | 'flat';
type StockFilter = 'all' | 'low' | 'negative';
type DailyMovementType = Exclude<MovementType, 'ยกมา'>;

interface DailyMovementOption {
  value: DailyMovementType;
  label: string;
  signLabel: string;
  description: string;
  tone: 'emerald' | 'slate' | 'rose';
}

const DAILY_MOVEMENT_OPTIONS: readonly DailyMovementOption[] = [
  {
    value: 'รับเข้า',
    label: 'รับเข้า (+)',
    signLabel: '+ เพิ่มสต็อก',
    description: 'รับสินค้าผลิตเสร็จ, รับคืนจากลูกค้า, หรือปรับยอดสต็อกเพิ่ม',
    tone: 'emerald',
  },
  {
    value: 'ขาย',
    label: 'ขายตรง (-)',
    signLabel: '- ตัดสต็อก · นับยอดขาย',
    description:
      'ขายตรง / แชทนอกไฟล์นำเข้า (ต้องระบุช่องทาง · นับรวมในต้นทุน COGS และยอดขายหน้าภาพรวม)',
    tone: 'slate',
  },
  {
    value: 'ปรับลด',
    label: 'ปรับลด (-)',
    signLabel: '- ตัดสต็อก · ไม่นับยอดขาย',
    description:
      'ชำรุด, สูญหาย, แจกตัวอย่าง, หรือปรับยอดนับขาด (ไม่นับเป็นยอดขายในหน้าภาพรวม)',
    tone: 'rose',
  },
];

interface GroupedProductStock {
  product_id: number;
  product_code: string;
  pattern: string;
  product_name: string;
  product_status: 'active' | 'inactive';
  total_stock: number;
  low_count: number;
  negative_count: number;
  skus: CurrentStockRow[];
}

interface DailyMovementFormState {
  stock_sku_id: string;
  movement_type: DailyMovementType;
  quantity: string;
  channel: string;
  occurred_at: string;
  note: string;
}

interface OpeningBalanceFormState {
  stock_sku_id: string;
  quantity: string;
  occurred_at: string;
  note: string;
}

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
  if (isApiClientError(error) && error.code === 'DUPLICATE_OPENING_BALANCE') {
    return "มีรายการ 'ยกมา' (Opening Balance) ที่ยังไม่ถูกยกเลิกของสีสินค้านี้อยู่แล้วในวันเดียวกัน กรุณาเปลี่ยนวันที่ หรือยกเลิกรายการเดิมในประวัติก่อนบันทึกใหม่";
  }
  const message = getErrorMessage(error);
  if (/Duplicate Opening Balance/i.test(message)) {
    return "มีรายการ 'ยกมา' (Opening Balance) ที่ยังไม่ถูกยกเลิกของสีสินค้านี้อยู่แล้วในวันเดียวกัน กรุณาเปลี่ยนวันที่ หรือยกเลิกรายการเดิมในประวัติก่อนบันทึกใหม่";
  }
  if (/channel is required/i.test(message)) {
    return "กรุณาระบุช่องทางการขาย (Channel) เมื่อบันทึกประเภท 'ขาย'";
  }
  if (/positive integer/i.test(message)) {
    return 'จำนวน (Quantity) ต้องเป็นจำนวนเต็มบวกมากกว่า 0';
  }
  return message;
}

function formatSkuOptionLabel(row: CurrentStockRow): string {
  const namePart = row.product_name ? ` · ${row.product_name}` : '';
  return `${row.sku_code} — สี${row.color}${namePart} (คงเหลือ: ${row.current_stock})`;
}

export function StockPage({ onDataChanged }: StockPageProps) {
  const [stockRows, setStockRows] = useState<CurrentStockRow[]>([]);
  const [channels, setChannels] = useState<string[]>([
    'Facebook',
    'Shopee',
    'TikTok',
  ]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<StockViewMode>('grouped');
  const [searchQuery, setSearchQuery] = useState('');
  const [stockFilter, setStockFilter] = useState<StockFilter>('all');
  const [showInactive, setShowInactive] = useState(false);
  const [expandedProductIds, setExpandedProductIds] = useState<Set<number>>(
    () => new Set(),
  );

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Opening Balance ("ตั้งยอดนับจริง (ยกมา)") Modal
  const [openingModalOpen, setOpeningModalOpen] = useState(false);
  const [openingForm, setOpeningForm] = useState<OpeningBalanceFormState>({
    stock_sku_id: '',
    quantity: '1',
    occurred_at: currentDatetimeLocal(),
    note: '',
  });
  const [openingSaving, setOpeningSaving] = useState(false);
  const [openingError, setOpeningError] = useState<string | null>(null);

  // Daily Movement ("บันทึกความเคลื่อนไหว") Modal
  const [movementModalOpen, setMovementModalOpen] = useState(false);
  const [movementForm, setMovementForm] = useState<DailyMovementFormState>({
    stock_sku_id: '',
    movement_type: 'รับเข้า',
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
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [showVoidedInDrawer, setShowVoidedInDrawer] = useState(false);

  // Void movement prompt modal
  const [voidTarget, setVoidTarget] = useState<StockLedgerEntryRow | null>(
    null,
  );
  const [voidReason, setVoidReason] = useState('');
  const [voidSaving, setVoidSaving] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);

  const loadStockData = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!options.silent) {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const [rows, chList] = await Promise.all([
          listCurrentStock(),
          listChannels(),
        ]);
        setStockRows(rows);
        setChannels(chList);
      } catch (err) {
        setLoadError(getErrorMessage(err));
      } finally {
        if (!options.silent) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadStockData();
  }, [loadStockData]);

  const loadDrawerHistory = useCallback(
    async (stockSkuId: number, options: { silent?: boolean } = {}) => {
      if (!options.silent) {
        setDrawerLoading(true);
      }
      setDrawerError(null);
      try {
        const ledger = await listStockMovements({
          skuId: stockSkuId,
          limit: 300,
        });
        setLedgerEntries(ledger);
      } catch (err) {
        setDrawerError(getErrorMessage(err));
      } finally {
        if (!options.silent) {
          setDrawerLoading(false);
        }
      }
    },
    [],
  );

  const isAnyModalOpen =
    openingModalOpen || movementModalOpen || voidTarget !== null;

  useLiveRefresh({
    onRefresh: async () => {
      await loadStockData({ silent: true });
      if (drawerSku) {
        await loadDrawerHistory(drawerSku.stock_sku_id, { silent: true });
      }
    },
    isPaused: isAnyModalOpen,
  });

  function openDrawerForSku(row: CurrentStockRow) {
    setDrawerSku(row);
    setShowVoidedInDrawer(false);
    void loadDrawerHistory(row.stock_sku_id);
  }

  const defaultSaleChannel = useMemo(() => {
    return channels.includes('Facebook')
      ? 'Facebook'
      : (channels[0] ?? 'Facebook');
  }, [channels]);

  function getDefaultSku(preselectedSku?: CurrentStockRow): CurrentStockRow | undefined {
    return (
      preselectedSku ??
      stockRows.find(
        (r) => r.status === 'active' && r.product_status === 'active',
      ) ??
      stockRows[0]
    );
  }

  function openOpeningBalanceModal(preselectedSku?: CurrentStockRow) {
    const target = getDefaultSku(preselectedSku);
    setOpeningForm({
      stock_sku_id: target ? String(target.stock_sku_id) : '',
      quantity: target && target.current_stock > 0 ? String(target.current_stock) : '1',
      occurred_at: currentDatetimeLocal(),
      note: '',
    });
    setOpeningError(null);
    setOpeningModalOpen(true);
  }

  function openMovementModal(preselectedSku?: CurrentStockRow) {
    const target = getDefaultSku(preselectedSku);
    setMovementForm({
      stock_sku_id: target ? String(target.stock_sku_id) : '',
      movement_type: 'รับเข้า',
      quantity: '1',
      channel: '',
      occurred_at: currentDatetimeLocal(),
      note: '',
    });
    setMovementError(null);
    setMovementModalOpen(true);
  }

  function handleMovementTypeChange(nextType: DailyMovementType) {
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

  async function handleSubmitOpeningBalance(event: React.FormEvent) {
    event.preventDefault();
    setOpeningError(null);

    const stockSkuId = Number(openingForm.stock_sku_id);
    if (!Number.isInteger(stockSkuId) || stockSkuId <= 0) {
      setOpeningError('กรุณาเลือกสินค้าและสี (Stock SKU)');
      return;
    }

    const qtyRaw = openingForm.quantity.trim();
    const qtyNum = Number(qtyRaw);
    if (!qtyRaw || !Number.isInteger(qtyNum) || qtyNum <= 0) {
      setOpeningError('จำนวนนับจริง (ยกมา) ต้องเป็นจำนวนเต็มบวกมากกว่า 0');
      return;
    }

    if (!openingForm.occurred_at.trim()) {
      setOpeningError('กรุณาระบุวันและเวลาที่ตรวจนับจริง');
      return;
    }

    const occurredAtIso = normalizeDatetimeLocalToIso(openingForm.occurred_at);
    const targetRow = stockRows.find((r) => r.stock_sku_id === stockSkuId);

    setOpeningSaving(true);
    try {
      await recordStockMovement({
        stock_sku_id: stockSkuId,
        movement_type: 'ยกมา',
        quantity: qtyNum,
        channel: null,
        occurred_at: occurredAtIso,
        note: openingForm.note,
      });

      setOpeningModalOpen(false);
      setFeedback({
        type: 'success',
        text: `ตั้งยอดนับจริง (ยกมา) ${targetRow ? `${targetRow.sku_code} ` : ''}จำนวน ${formatUnits(qtyNum)} ชิ้นเรียบร้อยแล้ว`,
      });

      await loadStockData();
      if (drawerSku && drawerSku.stock_sku_id === stockSkuId) {
        await loadDrawerHistory(stockSkuId);
      }
      onDataChanged?.();
    } catch (err) {
      setOpeningError(mapStockMovementError(err));
    } finally {
      setOpeningSaving(false);
    }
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
      setMovementError("กรุณาเลือกช่องทางขาย (Channel) สำหรับประเภท 'ขายตรง'");
      return;
    }

    if (!movementForm.occurred_at.trim()) {
      setMovementError('กรุณาระบุวันและเวลาที่เกิดรายการ');
      return;
    }

    const occurredAtIso = normalizeDatetimeLocalToIso(movementForm.occurred_at);
    const targetRow = stockRows.find((r) => r.stock_sku_id === stockSkuId);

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
        text: `บันทึก '${movementForm.movement_type}' ${targetRow ? `${targetRow.sku_code} ` : ''}จำนวน ${formatUnits(qtyNum)} ชิ้นเรียบร้อยแล้ว`,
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
        voidTarget.source_id,
        voidReason.trim() || 'ยกเลิกรายการที่บันทึกผิดพลาด',
      );
      setVoidTarget(null);
      setVoidReason('');
      setFeedback({
        type: 'success',
        text: `ยกเลิกรายการ '${voidTarget.movement_type}' จำนวน ${formatUnits(Math.abs(voidTarget.signed_qty))} ชิ้นเรียบร้อยแล้ว`,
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
      (r) =>
        showInactive || (r.status === 'active' && r.product_status === 'active'),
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
    return {
      totalSkus: activeRows.length,
      negativeCount,
      lowCount,
    };
  }, [activeRows]);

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
        row.sku_code.toLowerCase().includes(q) ||
        row.product_code.toLowerCase().includes(q) ||
        row.pattern.toLowerCase().includes(q) ||
        row.product_name.toLowerCase().includes(q) ||
        row.color.toLowerCase().includes(q) ||
        row.note.toLowerCase().includes(q)
      );
    });
  }, [activeRows, stockFilter, searchQuery]);

  const groupedProducts = useMemo<GroupedProductStock[]>(() => {
    const map = new Map<number, GroupedProductStock>();
    for (const row of filteredStockRows) {
      let group = map.get(row.product_id);
      if (!group) {
        group = {
          product_id: row.product_id,
          product_code: row.product_code,
          pattern: row.pattern,
          product_name: row.product_name,
          product_status: row.product_status,
          total_stock: 0,
          low_count: 0,
          negative_count: 0,
          skus: [],
        };
        map.set(row.product_id, group);
      }
      group.skus.push(row);
      group.total_stock += row.current_stock;
      if (row.current_stock < 0) {
        group.negative_count += 1;
      } else if (row.current_stock <= row.low_stock_threshold) {
        group.low_count += 1;
      }
    }
    return Array.from(map.values());
  }, [filteredStockRows]);

  const forceExpandAll = searchQuery.trim() !== '' || stockFilter !== 'all';

  function toggleGroupExpand(productId: number) {
    setExpandedProductIds((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) {
        next.delete(productId);
      } else {
        next.add(productId);
      }
      return next;
    });
  }

  const allGroupsExpanded =
    groupedProducts.length > 0 &&
    groupedProducts.every(
      (g) => forceExpandAll || expandedProductIds.has(g.product_id),
    );

  function handleToggleExpandAllGroups() {
    if (allGroupsExpanded) {
      setExpandedProductIds(new Set());
    } else {
      setExpandedProductIds(new Set(groupedProducts.map((g) => g.product_id)));
    }
  }

  // Keep drawer header synchronized with latest current_stock after movements/voids
  const syncedDrawerSku = useMemo(() => {
    if (!drawerSku) return null;
    return (
      stockRows.find((r) => r.stock_sku_id === drawerSku.stock_sku_id) ??
      drawerSku
    );
  }, [drawerSku, stockRows]);

  const activeLedgerEntries = useMemo(
    () => ledgerEntries.filter((entry) => entry.voided_at === null),
    [ledgerEntries],
  );

  const voidedLedgerEntries = useMemo(
    () => ledgerEntries.filter((entry) => entry.voided_at !== null),
    [ledgerEntries],
  );

  const selectedOpeningRow = useMemo(
    () =>
      stockRows.find(
        (r) => String(r.stock_sku_id) === openingForm.stock_sku_id,
      ) ?? null,
    [stockRows, openingForm.stock_sku_id],
  );

  const selectedMovementRow = useMemo(
    () =>
      stockRows.find(
        (r) => String(r.stock_sku_id) === movementForm.stock_sku_id,
      ) ?? null,
    [stockRows, movementForm.stock_sku_id],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="คลังสินค้าและบัญชีสต็อก (Append-Only Ledger)"
        title="สต็อกและความเคลื่อนไหว"
        subtitle="ติดตามยอดคงเหลือรายสี (Current Stock) คำนวณจากยอดนับจริง (ยกมา) ล่าสุด + ความเคลื่อนไหว + ยอดขายที่กระทบสต็อก"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openOpeningBalanceModal()}
              disabled={stockRows.length === 0}
              className="wb-btn-secondary"
            >
              <ClipboardCheck className="h-4 w-4 text-slate-600" />
              ตั้งยอดนับจริง (ยกมา)
            </button>
            <button
              type="button"
              onClick={() => openMovementModal()}
              disabled={stockRows.length === 0}
              className="wb-btn-primary"
            >
              <Plus className="h-4 w-4" />
              บันทึกความเคลื่อนไหว
            </button>
          </div>
        }
      />

      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="shrink-0 text-xs font-medium underline opacity-80 hover:opacity-100"
          >
            ปิด
          </button>
        </div>
      )}

      {loadError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          ไม่สามารถโหลดข้อมูลสต็อกได้: {loadError}
        </div>
      )}

      {/* Clean 3 KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <MetricCard
          label="จำนวนสีทั้งหมด (Stock SKU)"
          value={formatUnits(metrics.totalSkus)}
          subtitle={showInactive ? 'รวมรายการที่ปิดใช้งาน' : 'เฉพาะที่ใช้งานอยู่'}
          icon={<Boxes className="h-4 w-4" />}
        />
        <MetricCard
          label="สต็อกใกล้หมด (≤ จุดเตือน)"
          value={formatUnits(metrics.lowCount)}
          tone={metrics.lowCount > 0 ? 'warning' : 'default'}
          subtitle="ควรวางแผนผลิตหรือเติมสต็อกเพิ่ม"
        />
        <MetricCard
          label="สต็อกติดลบ (< 0)"
          value={formatUnits(metrics.negativeCount)}
          tone={metrics.negativeCount > 0 ? 'danger' : 'default'}
          subtitle="อาจขาดยอดรับเข้าหรือยังไม่ได้ตั้งยอดยกมา"
        />
      </div>

      {/* Filter & View Switcher Bar */}
      <Card padding="sm">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative min-w-64 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ค้นหารหัส SKU, Product Code, ลายผ้า, ชื่อสินค้า หรือสี..."
                className="wb-input pl-9"
              />
            </div>

            <div className="hidden md:block">
              <SegmentedControl<StockViewMode>
                size="sm"
                ariaLabel="รูปแบบการแสดงผลสต็อก"
                value={viewMode}
                onChange={setViewMode}
                options={[
                  {
                    value: 'grouped',
                    label: 'จัดกลุ่มตามสินค้า',
                    count: groupedProducts.length,
                    icon: <Layers className="h-3.5 w-3.5" />,
                  },
                  {
                    value: 'flat',
                    label: 'แสดงรายสีทั้งหมด',
                    count: filteredStockRows.length,
                    icon: <List className="h-3.5 w-3.5" />,
                  },
                ]}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-2.5">
            <SegmentedControl<StockFilter>
              size="sm"
              ariaLabel="กรองสถานะสต็อก"
              value={stockFilter}
              onChange={setStockFilter}
              options={[
                { value: 'all', label: 'ทั้งหมด' },
                {
                  value: 'low',
                  label: 'ใกล้หมด / ติดลบ',
                  count: metrics.lowCount + metrics.negativeCount,
                },
                {
                  value: 'negative',
                  label: 'เฉพาะติดลบ',
                  count: metrics.negativeCount,
                },
              ]}
            />

            <div className="flex items-center gap-4">
              {viewMode === 'grouped' &&
                groupedProducts.length > 0 &&
                !forceExpandAll && (
                  <button
                    type="button"
                    onClick={handleToggleExpandAllGroups}
                    className="text-xs font-medium text-slate-600 transition hover:text-slate-900 hover:underline"
                  >
                    {allGroupsExpanded ? 'ย่อทั้งหมด' : 'ขยายทั้งหมด'}
                  </button>
                )}

              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={showInactive}
                  onChange={(e) => setShowInactive(e.target.checked)}
                  className="rounded border-slate-300"
                />
                แสดงรายการที่ปิดใช้งาน
              </label>
            </div>
          </div>
        </div>
      </Card>

      {/* Main Stock Table (Grouped vs Flat) */}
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
              ? 'เพิ่มสินค้าและสีสินค้าที่หน้า "รายการสินค้า" ก่อนเริ่มตั้งยอดยกมาและบันทึกความเคลื่อนไหว'
              : 'ลองเปลี่ยนคำค้นหาหรือตัวกรองสถานะสต็อก'
          }
        />
      ) : (
        <>
          {/* Mobile Compact SKU Cards (< md) */}
          <div className="space-y-3 md:hidden">
            {filteredStockRows.map((row) => {
              const statusInfo = getStockStatusBadge(row);

              return (
                <div
                  key={row.stock_sku_id}
                  className={`rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs ${
                    row.status === 'inactive' ||
                    row.product_status === 'inactive'
                      ? 'opacity-75'
                      : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <SkuThumbnail
                        imageRelPath={row.image_rel_path}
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
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <SkuCodePill
                            skuCode={row.sku_code}
                            isCustom={Boolean(row.is_custom_sku)}
                            size="sm"
                          />
                          <Badge dot variant={statusInfo.variant}>
                            {statusInfo.label}
                          </Badge>
                        </div>
                        {row.product_name && (
                          <div className="mt-1 truncate text-xs text-slate-500">
                            {row.product_name}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div className="text-[10px] text-slate-400">คงเหลือ</div>
                      <div
                        className={`tabular-nums text-xl font-bold leading-tight ${
                          row.current_stock < 0
                            ? 'text-rose-700'
                            : row.current_stock <= row.low_stock_threshold
                              ? 'text-amber-700'
                              : 'text-slate-900'
                        }`}
                      >
                        {formatUnits(row.current_stock)}
                      </div>
                      <div className="tabular-nums text-[10px] text-slate-400">
                        เตือน ≤ {formatUnits(row.low_stock_threshold)}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-2.5">
                    <button
                      type="button"
                      onClick={() => openMovementModal(row)}
                      className="inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--wb-primary)] px-2.5 py-2 text-xs font-medium text-white transition active:scale-[0.99]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      บันทึก
                    </button>
                    <button
                      type="button"
                      onClick={() => openOpeningBalanceModal(row)}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                    >
                      <ClipboardCheck className="h-3.5 w-3.5" />
                      ยกมา
                    </button>
                    <button
                      type="button"
                      onClick={() => openDrawerForSku(row)}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                    >
                      <History className="h-3.5 w-3.5" />
                      ประวัติ
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop & Tablet Stock Tables (>= md) */}
          <div className="hidden md:block">
            {viewMode === 'grouped' ? (
              <Card padding="none" className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr>
                        <th className="wb-th w-10 text-center" />
                        <th className="wb-th">สินค้า (รหัส / ลาย)</th>
                        <th className="wb-th text-center">จำนวนสี</th>
                        <th className="wb-th text-right">สต็อกรวมทุกสี</th>
                        <th className="wb-th">สรุปสถานะ</th>
                        <th className="wb-th text-right">จัดการ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {groupedProducts.map((group) => {
                        const isExpanded =
                          forceExpandAll ||
                          expandedProductIds.has(group.product_id);

                        return (
                          <GroupedStockRows
                            key={group.product_id}
                            group={group}
                            isExpanded={isExpanded}
                            onToggleExpand={() =>
                              toggleGroupExpand(group.product_id)
                            }
                            onRecordMovement={openMovementModal}
                            onOpenDrawer={openDrawerForSku}
                          />
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>
            ) : (
              <Card padding="none" className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr>
                        <th className="wb-th">สินค้า / สี / รหัส SKU</th>
                        <th className="wb-th text-right">
                          คงเหลือ (Current Stock)
                        </th>
                        <th className="wb-th text-right">จุดเตือนต่ำกว่า</th>
                        <th className="wb-th">ยอดยกมาล่าสุด (Anchor)</th>
                        <th className="wb-th">สถานะสต็อก</th>
                        <th className="wb-th text-right">จัดการ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredStockRows.map((row) => {
                        const statusInfo = getStockStatusBadge(row);

                        return (
                          <tr
                            key={row.stock_sku_id}
                            className="transition-colors hover:bg-slate-50/90"
                          >
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-3">
                                <SkuThumbnail
                                  imageRelPath={row.image_rel_path}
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
                                        row.pattern === '(none)'
                                          ? 'neutral'
                                          : 'info'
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
                                  <div className="mt-1 flex flex-wrap items-center gap-2">
                                    <SkuCodePill
                                      skuCode={row.sku_code}
                                      isCustom={Boolean(row.is_custom_sku)}
                                      size="sm"
                                    />
                                    {row.product_name && (
                                      <span className="max-w-48 truncate text-xs text-slate-500">
                                        {row.product_name}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="tabular-nums px-4 py-3 text-right text-base font-semibold">
                              <span
                                className={
                                  row.current_stock < 0
                                    ? 'text-rose-700'
                                    : row.current_stock <=
                                        row.low_stock_threshold
                                      ? 'text-amber-700'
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
                                <span className="text-slate-400">
                                  ยังไม่มียกมา
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <Badge dot variant={statusInfo.variant}>
                                {statusInfo.label}
                              </Badge>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openMovementModal(row)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
                                >
                                  <Plus className="h-3.5 w-3.5" />
                                  บันทึก
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDrawerForSku(row)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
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
          </div>
        </>
      )}

      {/* Dedicated Opening Balance Modal ("ตั้งยอดนับจริง (ยกมา)") */}
      <Modal
        open={openingModalOpen}
        onClose={() => !openingSaving && setOpeningModalOpen(false)}
        title="ตั้งยอดนับจริง (ยกมา)"
        subtitle="กำหนดยอดสต็อกตั้งต้นจากการตรวจนับจริง (Opening Balance Anchor)"
        closeDisabled={openingSaving}
      >
        <form
          onSubmit={(e) => void handleSubmitOpeningBalance(e)}
          className="space-y-4"
        >
          {openingError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-800">
              {openingError}
            </div>
          )}

          <div className="flex items-start gap-2.5 rounded-xl border border-sky-200 bg-sky-50/80 p-3 text-xs leading-relaxed text-sky-950">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-700" />
            <div>
              <div className="font-semibold text-sky-900">
                หลักการคำนวณจุดตัดยอด (Anchor Cutoff)
              </div>
              <p className="mt-0.5 text-sky-800">
                ระบบจะเริ่มคำนวณสต็อกคงเหลือจากยอด <strong>ยกมา</strong> ล่าสุดนี้เป็นต้นไป
                รายการความเคลื่อนไหวและยอดขายที่เกิด <strong>ก่อน</strong> วันเวลาที่ตั้งยอดยกมาจะไม่ถูกนำมาบวกลบซ้ำ
                (แต่ยังคงแสดงอยู่ในประวัติย้อนหลังครบถ้วน)
              </p>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              รหัส SKU / สีสินค้า <span className="text-rose-600">*</span>
            </label>
            <select
              value={openingForm.stock_sku_id}
              onChange={(e) =>
                setOpeningForm((prev) => ({
                  ...prev,
                  stock_sku_id: e.target.value,
                }))
              }
              className="wb-input font-mono text-xs sm:text-sm"
              required
            >
              <option value="" disabled>
                -- เลือกรหัส SKU --
              </option>
              {stockRows.map((row) => (
                <option key={row.stock_sku_id} value={row.stock_sku_id}>
                  {formatSkuOptionLabel(row)}
                </option>
              ))}
            </select>
            {selectedOpeningRow && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <SkuCodePill
                  skuCode={selectedOpeningRow.sku_code}
                  isCustom={Boolean(selectedOpeningRow.is_custom_sku)}
                  size="sm"
                />
                <span>
                  ยอดยกมาเดิม:{' '}
                  <strong className="tabular-nums text-slate-700">
                    {selectedOpeningRow.last_opening_at
                      ? formatDateTime(selectedOpeningRow.last_opening_at)
                      : 'ยังไม่เคยตั้ง'}
                  </strong>
                </span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                ยอดที่นับได้จริง (ชิ้น) <span className="text-rose-600">*</span>
              </label>
              <input
                type="number"
                min="1"
                step="1"
                value={openingForm.quantity}
                onChange={(e) =>
                  setOpeningForm((prev) => ({
                    ...prev,
                    quantity: e.target.value,
                  }))
                }
                className="wb-input tabular-nums"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                วันเวลาที่ตรวจนับ (Anchor Time){' '}
                <span className="text-rose-600">*</span>
              </label>
              <input
                type="datetime-local"
                value={openingForm.occurred_at}
                onChange={(e) =>
                  setOpeningForm((prev) => ({
                    ...prev,
                    occurred_at: e.target.value,
                  }))
                }
                className="wb-input tabular-nums"
                required
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              หมายเหตุการตรวจนับ
            </label>
            <textarea
              rows={2}
              value={openingForm.note}
              onChange={(e) =>
                setOpeningForm((prev) => ({ ...prev, note: e.target.value }))
              }
              placeholder="เช่น นับสต็อกจริงต้นเดือน / ตรวจนับคลังหลังปรับผังชั้นวาง"
              className="wb-input"
            />
          </div>

          <div className="flex justify-end gap-2.5 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setOpeningModalOpen(false)}
              disabled={openingSaving}
              className="wb-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={openingSaving}
              className="wb-btn-primary"
            >
              {openingSaving ? 'กำลังบันทึก...' : 'บันทึกยอดนับจริง (ยกมา)'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Streamlined Daily Stock Movement Modal (3 options: รับเข้า / ขาย / ปรับลด) */}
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
              รหัส SKU / สีสินค้า <span className="text-rose-600">*</span>
            </label>
            <select
              value={movementForm.stock_sku_id}
              onChange={(e) =>
                setMovementForm((prev) => ({
                  ...prev,
                  stock_sku_id: e.target.value,
                }))
              }
              className="wb-input font-mono text-xs sm:text-sm"
              required
            >
              <option value="" disabled>
                -- เลือกรหัส SKU --
              </option>
              {stockRows.map((row) => (
                <option key={row.stock_sku_id} value={row.stock_sku_id}>
                  {formatSkuOptionLabel(row)}
                </option>
              ))}
            </select>
            {selectedMovementRow && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <SkuCodePill
                  skuCode={selectedMovementRow.sku_code}
                  isCustom={Boolean(selectedMovementRow.is_custom_sku)}
                  size="sm"
                />
                <span>
                  คงเหลือปัจจุบัน:{' '}
                  <strong className="tabular-nums text-slate-800">
                    {formatUnits(selectedMovementRow.current_stock)} ชิ้น
                  </strong>
                </span>
              </div>
            )}
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-700">
              ประเภทความเคลื่อนไหว <span className="text-rose-600">*</span>
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {DAILY_MOVEMENT_OPTIONS.map((opt) => {
                const selected = movementForm.movement_type === opt.value;
                const Icon =
                  opt.value === 'รับเข้า'
                    ? ArrowUpRight
                    : opt.value === 'ขาย'
                      ? ShoppingBag
                      : ArrowDownRight;

                const selectedClasses =
                  opt.tone === 'emerald'
                    ? 'border-emerald-700 bg-emerald-700 text-white'
                    : opt.tone === 'rose'
                      ? 'border-rose-700 bg-rose-700 text-white'
                      : 'border-slate-900 bg-slate-900 text-white';

                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleMovementTypeChange(opt.value)}
                    className={`rounded-xl border px-3 py-2.5 text-left transition ${
                      selected
                        ? selectedClasses
                        : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{opt.label}</span>
                    </div>
                    <div
                      className={`mt-1 text-[11px] ${
                        selected ? 'text-white/85' : 'text-slate-500'
                      }`}
                    >
                      {opt.signLabel}
                    </div>
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
              {
                DAILY_MOVEMENT_OPTIONS.find(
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
                className="wb-input tabular-nums"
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
                className="wb-input"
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
              className="wb-input tabular-nums"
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
              placeholder={
                movementForm.movement_type === 'รับเข้า'
                  ? 'เช่น รับงานผลิตล็อตใหม่ / ลูกค้าส่งคืนสภาพดี'
                  : movementForm.movement_type === 'ขาย'
                    ? 'เช่น ขายลูกค้าแชท Facebook / หน้าร้าน'
                    : 'เช่น สินค้ามีตำหนิ / แจกตัวอย่าง'
              }
              className="wb-input"
            />
          </div>

          <div className="flex justify-end gap-2.5 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setMovementModalOpen(false)}
              disabled={movementSaving}
              className="wb-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={movementSaving}
              className="wb-btn-primary"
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
        width="lg"
        title={
          syncedDrawerSku
            ? `${syncedDrawerSku.product_code} (${syncedDrawerSku.pattern}) — สี${syncedDrawerSku.color}`
            : ''
        }
        subtitle={
          syncedDrawerSku?.product_name
            ? syncedDrawerSku.product_name
            : undefined
        }
        headerExtra={
          syncedDrawerSku ? (
            <SkuCodePill
              skuCode={syncedDrawerSku.sku_code}
              isCustom={Boolean(syncedDrawerSku.is_custom_sku)}
              size="md"
            />
          ) : undefined
        }
        footer={
          syncedDrawerSku && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-500">
                จุดเริ่มต้นคำนวณ (ยกมาล่าสุด):{' '}
                <span className="tabular-nums font-medium text-slate-700">
                  {syncedDrawerSku.last_opening_at
                    ? formatDateTime(syncedDrawerSku.last_opening_at)
                    : 'ยังไม่มี (รวมทุกรายการ)'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openOpeningBalanceModal(syncedDrawerSku)}
                  className="wb-btn-secondary px-3 py-1.5 text-xs"
                >
                  <ClipboardCheck className="h-3.5 w-3.5" />
                  ตั้งยอดยกมา
                </button>
                <button
                  type="button"
                  onClick={() => openMovementModal(syncedDrawerSku)}
                  className="wb-btn-primary px-3 py-1.5 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  บันทึกความเคลื่อนไหว
                </button>
              </div>
            </div>
          )
        }
      >
        {syncedDrawerSku && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5">
              <div className="flex items-center gap-3">
                <SkuThumbnail
                  imageRelPath={syncedDrawerSku.image_rel_path}
                  alt={`${syncedDrawerSku.product_code} ${syncedDrawerSku.color}`}
                  size="lg"
                />
                <div>
                  <div className="text-xs text-slate-500">
                    สต็อกคงเหลือปัจจุบัน
                  </div>
                  <div className="tabular-nums text-2xl font-semibold text-slate-900">
                    {formatUnits(syncedDrawerSku.current_stock)} ชิ้น
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Badge
                  dot
                  variant={getStockStatusBadge(syncedDrawerSku).variant}
                >
                  {getStockStatusBadge(syncedDrawerSku).label}
                </Badge>
                <span className="tabular-nums text-xs text-slate-500">
                  จุดเตือน ≤ {syncedDrawerSku.low_stock_threshold}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-medium text-slate-600">
                แสดงรายการบันทึกเองและยอดขายจาก Marketplace (
                {activeLedgerEntries.length} รายการที่มีผล)
              </div>
              {voidedLedgerEntries.length > 0 && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={showVoidedInDrawer}
                    onChange={(e) => setShowVoidedInDrawer(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  แสดงรายการที่ยกเลิกแล้ว ({voidedLedgerEntries.length})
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
            ) : activeLedgerEntries.length === 0 &&
              (!showVoidedInDrawer || voidedLedgerEntries.length === 0) ? (
              <EmptyState
                icon={<History className="h-5 w-5" />}
                title="ยังไม่มีประวัติความเคลื่อนไหว"
                description="เริ่มตั้งยอดนับจริง (ยกมา) บันทึกรับเข้า หรือนำเข้าไฟล์ขายเพื่อดูความเคลื่อนไหวของสีนี้"
              />
            ) : (
              <div className="space-y-2">
                {activeLedgerEntries.map((entry) => {
                  const isBeforeAnchor =
                    syncedDrawerSku.last_opening_at !== null &&
                    entry.occurred_at < syncedDrawerSku.last_opening_at;

                  return (
                    <div
                      key={`${entry.source_type}-${entry.source_id}`}
                      className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3 ${
                        isBeforeAnchor
                          ? 'border-slate-200 bg-slate-50/60 opacity-70'
                          : 'border-slate-200 bg-white'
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

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                          <span className="tabular-nums">
                            วันเวลา: {formatDateTime(entry.occurred_at)}
                          </span>
                          {entry.created_by_name && (
                            <span className="inline-flex items-center gap-1 text-slate-600">
                              <User className="h-3 w-3 text-slate-400" />
                              โดย: {entry.created_by_name}
                            </span>
                          )}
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

                        {entry.source_type === 'manual' &&
                          entry.voided_at === null && (
                            <button
                              type="button"
                              onClick={() => {
                                setVoidTarget(entry);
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

                {showVoidedInDrawer && voidedLedgerEntries.length > 0 && (
                  <div className="pt-3">
                    <div className="mb-2 text-xs font-semibold text-slate-500">
                      รายการที่ถูกยกเลิก (Voided — ไม่นำมาคำนวณสต็อก)
                    </div>
                    <div className="space-y-2">
                      {voidedLedgerEntries.map((entry) => (
                        <div
                          key={`voided-${entry.source_type}-${entry.source_id}`}
                          className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-100/80 p-3 opacity-75"
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant="danger">ยกเลิกแล้ว</Badge>
                              <span className="text-xs font-medium text-slate-700 line-through">
                                {entry.movement_type}
                                {entry.channel ? ` (${entry.channel})` : ''}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                              <span className="tabular-nums">
                                วันเวลา: {formatDateTime(entry.occurred_at)} ·
                                ยกเลิกเมื่อ: {formatDateTime(entry.voided_at)}
                              </span>
                              {entry.created_by_name && (
                                <span>บันทึกโดย: {entry.created_by_name}</span>
                              )}
                              {entry.voided_by_name && (
                                <span className="text-rose-700">
                                  ยกเลิกโดย: {entry.voided_by_name}
                                </span>
                              )}
                            </div>
                            {entry.note && (
                              <div className="text-xs text-slate-500">
                                หมายเหตุเดิม: {entry.note}
                              </div>
                            )}
                          </div>
                          <span className="tabular-nums text-sm font-medium text-slate-500 line-through">
                            {entry.signed_qty > 0
                              ? `+${formatUnits(entry.signed_qty)}`
                              : formatUnits(entry.signed_qty)}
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
          <form
            onSubmit={(e) => void handleConfirmVoid(e)}
            className="space-y-4"
          >
            {voidError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {voidError}
              </div>
            )}

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
              <div>
                ประเภท: <strong>{voidTarget.movement_type}</strong> · จำนวน:{' '}
                <strong className="tabular-nums">
                  {formatUnits(Math.abs(voidTarget.signed_qty))} ชิ้น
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
                className="wb-input"
                autoFocus
              />
            </div>

            <div className="flex justify-end gap-2.5 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                disabled={voidSaving}
                className="wb-btn-secondary"
              >
                ปิด
              </button>
              <button
                type="submit"
                disabled={voidSaving}
                className="wb-btn-danger"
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

interface GroupedStockRowsProps {
  group: GroupedProductStock;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onRecordMovement: (row: CurrentStockRow) => void;
  onOpenDrawer: (row: CurrentStockRow) => void;
}

function GroupedStockRows({
  group,
  isExpanded,
  onToggleExpand,
  onRecordMovement,
  onOpenDrawer,
}: GroupedStockRowsProps) {
  return (
    <>
      <tr
        onClick={onToggleExpand}
        className={`cursor-pointer transition-colors hover:bg-slate-50/90 ${
          group.product_status === 'inactive' ? 'bg-slate-50/50 opacity-75' : ''
        }`}
      >
        <td className="px-3 py-3 text-center">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand();
            }}
            aria-label={isExpanded ? 'ซ่อนรายการสี' : 'แสดงรายการสี'}
            className="rounded-md p-1 text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900"
          >
            {isExpanded ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </button>
        </td>
        <td className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="tabular-nums font-semibold text-slate-900">
              {group.product_code}
            </span>
            <Badge variant={group.pattern === '(none)' ? 'neutral' : 'info'}>
              {group.pattern}
            </Badge>
            {group.product_status === 'inactive' && (
              <Badge variant="neutral">ปิดใช้งาน</Badge>
            )}
          </div>
          {group.product_name && (
            <div className="mt-0.5 truncate text-xs text-slate-500">
              {group.product_name}
            </div>
          )}
        </td>
        <td className="px-4 py-3 text-center">
          <span className="tabular-nums inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700">
            {group.skus.length} สี
          </span>
        </td>
        <td className="tabular-nums px-4 py-3 text-right text-base font-semibold">
          <span
            className={
              group.total_stock < 0
                ? 'text-rose-700'
                : group.negative_count > 0 || group.low_count > 0
                  ? 'text-amber-700'
                  : 'text-slate-900'
            }
          >
            {formatUnits(group.total_stock)}
          </span>
        </td>
        <td className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {group.negative_count > 0 && (
              <Badge dot variant="danger">
                {group.negative_count} สีติดลบ
              </Badge>
            )}
            {group.low_count > 0 && (
              <Badge dot variant="warning">
                {group.low_count} สีใกล้หมด
              </Badge>
            )}
            {group.negative_count === 0 && group.low_count === 0 && (
              <Badge dot variant="success">
                ปกติทั้งหมด
              </Badge>
            )}
          </div>
        </td>
        <td className="px-4 py-3 text-right">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand();
            }}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
          >
            {isExpanded ? 'ซ่อนรายสี' : 'ดูรายสี'}
          </button>
        </td>
      </tr>

      {isExpanded && (
        <tr className="bg-slate-50/70">
          <td colSpan={6} className="px-6 py-3.5">
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
              <div className="divide-y divide-slate-100">
                {group.skus.map((row) => {
                  const statusInfo = getStockStatusBadge(row);

                  return (
                    <div
                      key={row.stock_sku_id}
                      className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 transition-colors hover:bg-slate-50/60"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <SkuThumbnail
                          imageRelPath={row.image_rel_path}
                          alt={`${row.product_code} ${row.pattern} ${row.color}`}
                          size="md"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-900">
                              สี{row.color}
                            </span>
                            <SkuCodePill
                              skuCode={row.sku_code}
                              isCustom={Boolean(row.is_custom_sku)}
                              size="sm"
                            />
                            <Badge dot variant={statusInfo.variant}>
                              {statusInfo.label}
                            </Badge>
                            {row.status === 'inactive' && (
                              <Badge variant="neutral">ปิดใช้งาน</Badge>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-slate-500">
                            <span className="tabular-nums">
                              จุดเตือน: ≤ {formatUnits(row.low_stock_threshold)} ชิ้น
                            </span>
                            <span className="tabular-nums">
                              ยกมาล่าสุด:{' '}
                              {row.last_opening_at
                                ? formatDateTime(row.last_opening_at)
                                : 'ยังไม่มียกมา'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-4">
                        <div className="text-right">
                          <div className="text-[11px] text-slate-400">
                            คงเหลือ
                          </div>
                          <div
                            className={`tabular-nums text-base font-semibold ${
                              row.current_stock < 0
                                ? 'text-rose-700'
                                : row.current_stock <= row.low_stock_threshold
                                  ? 'text-amber-700'
                                  : 'text-slate-900'
                            }`}
                          >
                            {formatUnits(row.current_stock)}{' '}
                            <span className="text-xs font-normal text-slate-500">
                              ชิ้น
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onRecordMovement(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            บันทึก
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenDrawer(row)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
                          >
                            <History className="h-3.5 w-3.5" />
                            ประวัติ
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
