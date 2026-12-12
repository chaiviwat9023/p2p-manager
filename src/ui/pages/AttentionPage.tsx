import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookmarkCheck,
  CheckCircle2,
  Link2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import {
  formatStandardSku,
  normalizeMatchKey,
  normalizePattern,
} from '../../core/normalization';
import {
  isSkuAliasMatchType,
  type AttentionIssueType,
  type SkuAliasMatchType,
} from '../../core/types';
import {
  createColor,
  createPattern,
  isVersionConflictError,
  listColors,
  listPatterns,
  listProducts,
  listStockSkus,
  type AttentionLineRow,
  type ProductRow,
  type SkuAliasRow,
  type StockSkuWithProduct,
} from '../../api/client';
import {
  assignLineToStockSku,
  deleteSkuAlias,
  listNeedsAttentionLines,
  listSkuAliases,
  quickAddProductSkuAndResolve,
  reResolveAllUnresolvedLines,
  updateProductCostAndResolve,
  type AssignLineToStockSkuInput,
  type QuickAddProductSkuInput,
  type ReResolveResult,
  type UpdateProductCostInput,
} from '../../services';
import {
  Badge,
  Card,
  EmptyState,
  PageHeader,
  SegmentedControl,
  SkuCodePill,
} from '../components';
import { useLiveRefresh } from '../hooks/useLiveRefresh';

export interface AttentionPageProps {
  onResolved?: () => void;
}

type AttentionTopTab = 'queue' | 'aliases';
type IssueFilterTab = 'all' | AttentionIssueType;

function formatNumber(value: number): string {
  return new Intl.NumberFormat('th-TH').format(value);
}

function formatCurrency(value: number): string {
  return new Intl.NumberFormat('th-TH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatDateDisplay(value: string | null): string {
  if (!value) return 'ไม่ระบุวันที่';
  return value.replace('T', ' ').slice(0, 16);
}

function formatRematchSummary(
  baseText: string,
  rematch: ReResolveResult | null,
): string {
  if (!rematch) return baseText;
  const extras: string[] = [];
  if (rematch.skuUpdatedCount > 0) {
    extras.push(`จับคู่ SKU อัตโนมัติเพิ่ม ${formatNumber(rematch.skuUpdatedCount)} รายการ`);
  }
  if (rematch.costSyncedCount > 0) {
    extras.push(`อัปเดตต้นทุนย้อนหลัง ${formatNumber(rematch.costSyncedCount)} รายการ`);
  }
  if (extras.length === 0) return baseText;
  return `${baseText} (${extras.join(' · ')})`;
}

interface AssignStockSkuFormProps {
  row: AttentionLineRow;
  stockSkus: StockSkuWithProduct[];
  onSwitchToQuickAdd: () => void;
  onSubmit: (payload: AssignLineToStockSkuInput) => Promise<void>;
}

function AssignStockSkuForm({
  row,
  stockSkus,
  onSwitchToQuickAdd,
  onSubmit,
}: AssignStockSkuFormProps) {
  const hasSellerSku = normalizeMatchKey(row.seller_sku_raw).length > 0;
  const hasProductName = normalizeMatchKey(row.product_name_raw).length > 0;
  const canSaveAlias = hasSellerSku || hasProductName;

  const [skuQuery, setSkuQuery] = useState('');
  const [selectedSkuId, setSelectedSkuId] = useState<string>('');
  const [saveSkuAlias, setSaveSkuAlias] = useState<boolean>(canSaveAlias);
  const [matchType, setMatchType] = useState<SkuAliasMatchType>(
    hasSellerSku ? 'seller_sku' : 'product_name',
  );
  const [channelScope, setChannelScope] = useState<'channel' | 'all'>('channel');
  const [isSaving, setIsSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const filteredSkus = useMemo(() => {
    const q = normalizeMatchKey(skuQuery);
    if (!q) return stockSkus;
    return stockSkus.filter((s) => {
      const hay = normalizeMatchKey(
        `${s.sku_code} ${s.product_code} ${s.pattern} ${s.color} ${s.product_name}`,
      );
      return hay.includes(q);
    });
  }, [stockSkus, skuQuery]);

  const effectiveSelectedId = useMemo(() => {
    if (
      selectedSkuId &&
      filteredSkus.some((s) => String(s.id) === selectedSkuId)
    ) {
      return selectedSkuId;
    }
    return filteredSkus[0] ? String(filteredSkus[0].id) : '';
  }, [filteredSkus, selectedSkuId]);

  const selectedSku = useMemo(
    () => filteredSkus.find((s) => String(s.id) === effectiveSelectedId) ?? null,
    [effectiveSelectedId, filteredSkus],
  );

  const aliasPreview = useMemo(() => {
    if (!saveSkuAlias) return '';
    return matchType === 'seller_sku'
      ? normalizeMatchKey(row.seller_sku_raw)
      : normalizeMatchKey(row.product_name_raw);
  }, [matchType, row.product_name_raw, row.seller_sku_raw, saveSkuAlias]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const skuIdNum = Number(effectiveSelectedId);
    if (!Number.isInteger(skuIdNum) || skuIdNum <= 0) {
      setLocalError('กรุณาเลือก Stock SKU ที่ต้องการผูก');
      return;
    }

    setLocalError(null);
    setIsSaving(true);
    try {
      await onSubmit({
        lineId: row.id,
        stockSkuId: skuIdNum,
        version: row.version,
        saveSkuAlias: canSaveAlias && saveSkuAlias,
        aliasMatchType: matchType,
        channelScope: channelScope === 'channel' ? row.channel : null,
        sellerSkuRaw: row.seller_sku_raw,
        productNameRaw: row.product_name_raw,
      });
    } catch (err) {
      if (!isVersionConflictError(err)) {
        setLocalError(
          err instanceof Error ? err.message : 'ไม่สามารถผูก Stock SKU ได้',
        );
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-xl border border-slate-200 bg-slate-50/75 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
          <Link2 className="h-4 w-4 text-slate-600" aria-hidden="true" />
          <span>ผูกกับ Stock SKU ที่มีอยู่แล้ว</span>
        </div>
        <button
          type="button"
          onClick={onSwitchToQuickAdd}
          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-900"
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>สร้างสินค้า/สีใหม่ (Quick-Add)</span>
        </button>
      </div>

      {stockSkus.length === 0 ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900">
          <span>ยังไม่มี Stock SKU ในระบบ คุณสามารถสร้างสินค้าและสีใหม่ได้ทันที</span>
          <button
            type="button"
            onClick={onSwitchToQuickAdd}
            className="wb-btn-accent px-3 py-1.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>สร้างสินค้า/สีใหม่</span>
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="grid gap-2.5 sm:grid-cols-12">
            <div className="relative sm:col-span-5">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={skuQuery}
                onChange={(e) => setSkuQuery(e.target.value)}
                placeholder="ค้นหา SKU / รหัส / ลาย / สี / ชื่อ..."
                className="wb-input py-2 pl-8 text-xs"
              />
            </div>
            <div className="sm:col-span-7">
              <select
                value={effectiveSelectedId}
                onChange={(e) => setSelectedSkuId(e.target.value)}
                className="wb-input py-2 text-xs"
              >
                {filteredSkus.length === 0 ? (
                  <option value="">ไม่พบ Stock SKU ที่ตรงกับคำค้นหา</option>
                ) : (
                  filteredSkus.map((sku) => (
                    <option key={sku.id} value={String(sku.id)}>
                      {sku.sku_code} · {sku.product_code}
                      {sku.pattern !== '(none)' ? ` (${sku.pattern})` : ''} สี{sku.color}
                      {sku.product_name ? ` — ${sku.product_name}` : ''}
                      {sku.unit_cost != null
                        ? ` · ทุน ฿${formatCurrency(sku.unit_cost)}`
                        : ' · ยังไม่ตั้งต้นทุน'}
                      {sku.status === 'inactive' || sku.product_status === 'inactive'
                        ? ' [ปิดใช้งาน]'
                        : ''}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          {selectedSku && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200/80 bg-white px-3 py-2 text-xs text-slate-600">
              <span className="text-[11px] font-medium text-slate-500">SKU ที่เลือก:</span>
              <SkuCodePill
                skuCode={selectedSku.sku_code}
                isCustom={selectedSku.is_custom_sku === 1}
              />
              <span className="text-slate-400">·</span>
              <span>
                {selectedSku.product_code}
                {selectedSku.pattern !== '(none)' ? ` · ลาย ${selectedSku.pattern}` : ''} · สี
                {selectedSku.color}
              </span>
              {selectedSku.unit_cost != null ? (
                <Badge variant="success">ทุน ฿{formatCurrency(selectedSku.unit_cost)}</Badge>
              ) : (
                <Badge variant="warning">ยังไม่ตั้งต้นทุน</Badge>
              )}
            </div>
          )}

          {/* Teachable SKU Alias option */}
          <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800">
              <input
                type="checkbox"
                checked={canSaveAlias && saveSkuAlias}
                disabled={!canSaveAlias}
                onChange={(e) => setSaveSkuAlias(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-600"
              />
              <span>จำกฎ SKU Alias ถาวร (นำเข้าครั้งต่อไปจับคู่เข้า Stock SKU นี้อัตโนมัติ)</span>
            </label>

            {!canSaveAlias && (
              <p className="mt-1 text-[11px] text-slate-500">
                รายการนี้ไม่มีทั้ง Seller SKU และชื่อสินค้า จึงไม่สามารถสร้างกฎ Alias ได้
              </p>
            )}

            {canSaveAlias && saveSkuAlias && (
              <div className="mt-2.5 grid gap-2.5 border-t border-slate-100 pt-2.5 sm:grid-cols-2">
                <div>
                  <span className="block text-[11px] font-medium text-slate-500">
                    จับคู่จากคอลัมน์
                  </span>
                  <div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-800">
                    <label
                      className={`inline-flex items-center gap-1.5 ${
                        hasSellerSku ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name={`match-type-${row.id}`}
                        value="seller_sku"
                        disabled={!hasSellerSku}
                        checked={matchType === 'seller_sku'}
                        onChange={() => setMatchType('seller_sku')}
                      />
                      <span>Seller SKU</span>
                    </label>
                    <label
                      className={`inline-flex items-center gap-1.5 ${
                        hasProductName ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name={`match-type-${row.id}`}
                        value="product_name"
                        disabled={!hasProductName}
                        checked={matchType === 'product_name'}
                        onChange={() => setMatchType('product_name')}
                      />
                      <span>ชื่อสินค้า (Product Name)</span>
                    </label>
                  </div>
                </div>

                <div>
                  <span className="block text-[11px] font-medium text-slate-500">
                    ขอบเขตช่องทาง
                  </span>
                  <div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-800">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name={`channel-scope-${row.id}`}
                        value="channel"
                        checked={channelScope === 'channel'}
                        onChange={() => setChannelScope('channel')}
                      />
                      <span>เฉพาะ {row.channel}</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name={`channel-scope-${row.id}`}
                        value="all"
                        checked={channelScope === 'all'}
                        onChange={() => setChannelScope('all')}
                      />
                      <span>ทุกช่องทาง (*)</span>
                    </label>
                  </div>
                </div>

                {aliasPreview && (
                  <p className="text-[11px] text-slate-500 sm:col-span-2">
                    คีย์ที่จดจำ:{' '}
                    <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-800">
                      {aliasPreview}
                    </code>
                  </p>
                )}
              </div>
            )}
          </div>

          {localError && (
            <p className="text-xs font-medium text-rose-700">{localError}</p>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={isSaving || !effectiveSelectedId}
              className="wb-btn-primary px-4 py-2 text-xs"
            >
              {isSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>ผูก Stock SKU และบันทึก</span>
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

interface QuickAddSkuFormProps {
  row: AttentionLineRow;
  patterns: string[];
  colors: string[];
  hasExistingSkus: boolean;
  onSwitchToAssign: () => void;
  onAddPattern: (name: string) => Promise<string>;
  onAddColor: (name: string) => Promise<string>;
  onQuickAdd: (payload: QuickAddProductSkuInput) => Promise<void>;
}

function QuickAddSkuForm({
  row,
  patterns,
  colors,
  hasExistingSkus,
  onSwitchToAssign,
  onAddPattern,
  onAddColor,
  onQuickAdd,
}: QuickAddSkuFormProps) {
  const hasSellerSku = normalizeMatchKey(row.seller_sku_raw).length > 0;
  const hasProductName = normalizeMatchKey(row.product_name_raw).length > 0;
  const canSaveAlias = hasSellerSku || hasProductName;

  const [productCode, setProductCode] = useState('');
  const [pattern, setPattern] = useState<string>(patterns[0] ?? '(none)');
  const [color, setColor] = useState<string>(colors[0] ?? '');
  const [name, setName] = useState<string>(row.product_name_raw ?? '');
  const [unitCostStr, setUnitCostStr] = useState('');
  const [salePriceStr, setSalePriceStr] = useState('');

  const [isCustomSku, setIsCustomSku] = useState(false);
  const [customSkuCode, setCustomSkuCode] = useState('');

  const [saveSkuAlias, setSaveSkuAlias] = useState<boolean>(canSaveAlias);
  const [matchType, setMatchType] = useState<SkuAliasMatchType>(
    hasSellerSku ? 'seller_sku' : 'product_name',
  );
  const [channelScope, setChannelScope] = useState<'channel' | 'all'>('channel');

  const [showNewPatternInput, setShowNewPatternInput] = useState(false);
  const [newPatternName, setNewPatternName] = useState('');
  const [isAddingPattern, setIsAddingPattern] = useState(false);

  const [showNewColorInput, setShowNewColorInput] = useState(false);
  const [newColorName, setNewColorName] = useState('');
  const [isAddingColor, setIsAddingColor] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const patternOptions = useMemo(() => {
    const set = new Set<string>(patterns);
    if (pattern) set.add(pattern);
    return Array.from(set);
  }, [pattern, patterns]);

  const colorOptions = useMemo(() => {
    const set = new Set<string>(colors);
    if (color) set.add(color);
    return Array.from(set);
  }, [color, colors]);

  const effectiveColor = color || colorOptions[0] || '';

  const autoSkuPreview = useMemo(() => {
    const trimmedCode = productCode.trim();
    const trimmedColor = effectiveColor.trim();
    if (!trimmedCode || !trimmedColor) return '';
    return formatStandardSku(trimmedCode, pattern, trimmedColor);
  }, [effectiveColor, pattern, productCode]);

  const displaySkuPreview = isCustomSku ? customSkuCode.trim() : autoSkuPreview;

  const handleCreatePattern = async () => {
    const trimmed = newPatternName.trim();
    if (!trimmed) return;
    setIsAddingPattern(true);
    setLocalError(null);
    try {
      const added = await onAddPattern(trimmed);
      setPattern(added);
      setNewPatternName('');
      setShowNewPatternInput(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'เพิ่มลายไม่สำเร็จ');
    } finally {
      setIsAddingPattern(false);
    }
  };

  const handleCreateColor = async () => {
    const trimmed = newColorName.trim();
    if (!trimmed) return;
    setIsAddingColor(true);
    setLocalError(null);
    try {
      const added = await onAddColor(trimmed);
      setColor(added);
      setNewColorName('');
      setShowNewColorInput(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'เพิ่มสีใหม่ไม่สำเร็จ');
    } finally {
      setIsAddingColor(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedCode = productCode.trim();
    if (!trimmedCode) {
      setLocalError('กรุณาระบุรหัสสินค้า (Product Code)');
      return;
    }

    const trimmedColor = effectiveColor.trim();
    if (!trimmedColor) {
      setLocalError('กรุณาเลือกสีหรือเพิ่มสีใหม่');
      return;
    }

    if (isCustomSku && !customSkuCode.trim()) {
      setLocalError('กรุณาระบุรหัส SKU กำหนดเอง หรือปิดตัวเลือกกำหนด SKU เอง');
      return;
    }

    const parsedCost = Number(unitCostStr.trim());
    if (
      unitCostStr.trim() === '' ||
      !Number.isFinite(parsedCost) ||
      parsedCost < 0
    ) {
      setLocalError('กรุณาระบุต้นทุนต่อตัว (Unit Cost) เป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
      return;
    }

    let parsedSalePrice: number | null = null;
    if (salePriceStr.trim() !== '') {
      const val = Number(salePriceStr.trim());
      if (!Number.isFinite(val) || val < 0) {
        setLocalError('ราคาขายอ้างอิงต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
        return;
      }
      parsedSalePrice = val;
    }

    setLocalError(null);
    setIsSaving(true);
    try {
      await onQuickAdd({
        lineId: row.id,
        version: row.version,
        product_code: trimmedCode,
        pattern: normalizePattern(pattern),
        name: name.trim(),
        color: trimmedColor,
        unit_cost: parsedCost,
        sale_price: parsedSalePrice,
        sku_code: isCustomSku ? customSkuCode.trim() : undefined,
        is_custom_sku: isCustomSku,
        saveSkuAlias: canSaveAlias && saveSkuAlias,
        aliasMatchType: matchType,
        channelScope: channelScope === 'channel' ? row.channel : null,
        sellerSkuRaw: row.seller_sku_raw,
        productNameRaw: row.product_name_raw,
      });
    } catch (err) {
      if (!isVersionConflictError(err)) {
        setLocalError(err instanceof Error ? err.message : 'ไม่สามารถสร้างสินค้าและสีใหม่ได้');
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-xl border border-emerald-200/90 bg-emerald-50/35 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-950">
          <Sparkles className="h-4 w-4 text-emerald-700" aria-hidden="true" />
          <span>สร้างสินค้า/สีใหม่ (Quick-Add Stock SKU)</span>
        </div>
        {hasExistingSkus && (
          <button
            type="button"
            onClick={onSwitchToAssign}
            className="text-xs font-medium text-slate-600 underline hover:text-slate-900"
          >
            กลับไปเลือก Stock SKU ที่มีอยู่แล้ว
          </button>
        )}
      </div>

      {/* Live SKU Preview Bar */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-slate-500">ตัวอย่างรหัส Stock SKU:</span>
          {displaySkuPreview ? (
            <SkuCodePill
              skuCode={displaySkuPreview}
              isCustom={isCustomSku}
              copyable={false}
            />
          ) : (
            <span className="font-mono text-xs text-slate-400">
              กรอกรหัสสินค้าและเลือกสีเพื่อสร้าง SKU อัตโนมัติ
            </span>
          )}
        </div>
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            checked={isCustomSku}
            onChange={(e) => {
              const checked = e.target.checked;
              setIsCustomSku(checked);
              if (checked && !customSkuCode.trim() && autoSkuPreview) {
                setCustomSkuCode(autoSkuPreview);
              }
            }}
            className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-600"
          />
          <Pencil className="h-3 w-3 text-slate-500" aria-hidden="true" />
          <span>กำหนด SKU เอง</span>
        </label>
      </div>

      {isCustomSku && (
        <div className="mt-2.5">
          <label className="block text-[11px] font-medium text-slate-600">
            รหัส SKU กำหนดเอง (Custom SKU Code) *
          </label>
          <input
            type="text"
            value={customSkuCode}
            onChange={(e) => setCustomSkuCode(e.target.value)}
            placeholder="เช่น 3941-ช้าง-ดำ หรือรหัสที่ต้องการ"
            className="wb-input mt-1 py-2 font-mono text-xs"
          />
        </div>
      )}

      <div className="mt-3 grid gap-3 sm:grid-cols-12">
        <div className="sm:col-span-3">
          <label className="block text-[11px] font-medium text-slate-600">
            รหัสสินค้า (Code) *
          </label>
          <input
            type="text"
            value={productCode}
            onChange={(e) => setProductCode(e.target.value)}
            placeholder="เช่น 3941"
            className="wb-input mt-1 py-2 font-mono text-xs"
          />
        </div>

        <div className="sm:col-span-3">
          <div className="flex items-center justify-between">
            <label className="block text-[11px] font-medium text-slate-600">
              ลายผ้า (Pattern)
            </label>
            <button
              type="button"
              onClick={() => setShowNewPatternInput((v) => !v)}
              className="text-[11px] font-medium text-emerald-700 hover:text-emerald-900"
            >
              {showNewPatternInput ? 'ปิด' : '+ เพิ่มลาย'}
            </button>
          </div>
          <select
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            className="wb-input mt-1 py-2 text-xs"
          >
            {patternOptions.map((pat) => (
              <option key={pat} value={pat}>
                {pat}
              </option>
            ))}
          </select>
          {showNewPatternInput && (
            <div className="mt-1.5 flex gap-1.5">
              <input
                type="text"
                value={newPatternName}
                onChange={(e) => setNewPatternName(e.target.value)}
                placeholder="ชื่อลายใหม่"
                className="wb-input py-1 text-xs"
              />
              <button
                type="button"
                disabled={isAddingPattern || !newPatternName.trim()}
                onClick={() => void handleCreatePattern()}
                className="wb-btn-primary shrink-0 px-2.5 py-1 text-xs"
              >
                เพิ่ม
              </button>
            </div>
          )}
        </div>

        <div className="sm:col-span-3">
          <div className="flex items-center justify-between">
            <label className="block text-[11px] font-medium text-slate-600">
              สีมาตรฐาน (Color) *
            </label>
            <button
              type="button"
              onClick={() => setShowNewColorInput((v) => !v)}
              className="text-[11px] font-medium text-emerald-700 hover:text-emerald-900"
            >
              {showNewColorInput ? 'ปิด' : '+ เพิ่มสี'}
            </button>
          </div>
          <select
            value={effectiveColor}
            onChange={(e) => setColor(e.target.value)}
            className="wb-input mt-1 py-2 text-xs"
          >
            {colorOptions.length === 0 ? (
              <option value="">กรุณาเพิ่มสีใหม่</option>
            ) : (
              colorOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))
            )}
          </select>
          {showNewColorInput && (
            <div className="mt-1.5 flex gap-1.5">
              <input
                type="text"
                value={newColorName}
                onChange={(e) => setNewColorName(e.target.value)}
                placeholder="ชื่อสีใหม่ เช่น ครีม"
                className="wb-input py-1 text-xs"
              />
              <button
                type="button"
                disabled={isAddingColor || !newColorName.trim()}
                onClick={() => void handleCreateColor()}
                className="wb-btn-primary shrink-0 px-2.5 py-1 text-xs"
              >
                เพิ่ม
              </button>
            </div>
          )}
        </div>

        <div className="sm:col-span-3">
          <label className="block text-[11px] font-medium text-slate-600">
            ชื่อสินค้า (ไม่บังคับ)
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="ชื่อเรียกสินค้า"
            className="wb-input mt-1 py-2 text-xs"
          />
        </div>

        <div className="sm:col-span-4">
          <label className="block text-[11px] font-medium text-slate-600">
            ต้นทุนต่อตัว (Unit Cost · บาท) *
          </label>
          <input
            type="number"
            min="0"
            step="0.01"
            value={unitCostStr}
            onChange={(e) => setUnitCostStr(e.target.value)}
            placeholder="เช่น 85.00"
            className="wb-input mt-1 py-2 text-xs tabular-nums"
          />
        </div>

        <div className="sm:col-span-4">
          <label className="block text-[11px] font-medium text-slate-600">
            ราคาขายอ้างอิง (Sale Price · บาท)
          </label>
          <input
            type="number"
            min="0"
            step="0.01"
            value={salePriceStr}
            onChange={(e) => setSalePriceStr(e.target.value)}
            placeholder="ไม่บังคับ"
            className="wb-input mt-1 py-2 text-xs tabular-nums"
          />
        </div>

        <div className="flex items-end justify-end sm:col-span-4">
          <button
            type="submit"
            disabled={isSaving}
            className="wb-btn-accent w-full py-2 text-xs"
          >
            {isSaving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>สร้าง SKU และจับคู่รายการนี้</span>
          </button>
        </div>
      </div>

      {/* Optional Alias Save for Quick-Add */}
      {canSaveAlias && (
        <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={saveSkuAlias}
                onChange={(e) => setSaveSkuAlias(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-600"
              />
              <span>จำกฎ SKU Alias จากรายการนี้ด้วย</span>
            </label>
            {saveSkuAlias && (
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
                <select
                  value={matchType}
                  onChange={(e) => {
                    if (isSkuAliasMatchType(e.target.value)) {
                      setMatchType(e.target.value);
                    }
                  }}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-800"
                >
                  {hasSellerSku && <option value="seller_sku">Seller SKU</option>}
                  {hasProductName && <option value="product_name">ชื่อสินค้า</option>}
                </select>
                <select
                  value={channelScope}
                  onChange={(e) =>
                    setChannelScope(e.target.value === 'all' ? 'all' : 'channel')
                  }
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-800"
                >
                  <option value="channel">เฉพาะ {row.channel}</option>
                  <option value="all">ทุกช่องทาง (*)</option>
                </select>
              </div>
            )}
          </div>
        </div>
      )}

      {localError && (
        <p className="mt-2.5 text-xs font-medium text-rose-700">{localError}</p>
      )}
    </form>
  );
}

interface MissingCostFormProps {
  row: AttentionLineRow;
  productVersion: number | null;
  onSubmit: (payload: UpdateProductCostInput) => Promise<void>;
}

function MissingCostForm({ row, productVersion, onSubmit }: MissingCostFormProps) {
  const [unitCostStr, setUnitCostStr] = useState(
    row.unit_cost != null ? String(row.unit_cost) : '',
  );
  const [salePriceStr, setSalePriceStr] = useState(
    row.sale_price != null ? String(row.sale_price) : '',
  );
  const [isSaving, setIsSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (row.product_id === null || productVersion === null) {
      setLocalError('ไม่พบข้อมูลเวอร์ชันของสินค้าแม่ กรุณาโหลดข้อมูลล่าสุดแล้วลองอีกครั้ง');
      return;
    }

    const parsedCost = Number(unitCostStr.trim());
    if (
      unitCostStr.trim() === '' ||
      !Number.isFinite(parsedCost) ||
      parsedCost < 0
    ) {
      setLocalError('กรุณาระบุต้นทุนต่อตัว (Unit Cost) เป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
      return;
    }

    let parsedSalePrice: number | null = null;
    if (salePriceStr.trim() !== '') {
      const val = Number(salePriceStr.trim());
      if (!Number.isFinite(val) || val < 0) {
        setLocalError('ราคาขายอ้างอิงต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
        return;
      }
      parsedSalePrice = val;
    }

    setLocalError(null);
    setIsSaving(true);
    try {
      await onSubmit({
        productId: row.product_id,
        version: productVersion,
        unit_cost: parsedCost,
        sale_price: parsedSalePrice,
      });
    } catch (err) {
      if (!isVersionConflictError(err)) {
        setLocalError(
          err instanceof Error ? err.message : 'ไม่สามารถบันทึกต้นทุนสินค้าได้',
        );
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-xl border border-rose-200/80 bg-rose-50/35 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-900">
          <Tag className="h-4 w-4 text-rose-600" aria-hidden="true" />
          <span>ตั้งต้นทุนสินค้า (Update Unit Cost)</span>
          {row.sku_code && <SkuCodePill skuCode={row.sku_code} />}
        </div>
        <span className="text-xs text-slate-600">
          {row.product_code}
          {row.pattern && row.pattern !== '(none)' ? ` (${row.pattern})` : ''}
          {row.color ? ` · สี${row.color}` : ''}
          {row.product_name ? ` — ${row.product_name}` : ''}
        </span>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-12">
        <div className="sm:col-span-4">
          <label className="block text-[11px] font-medium text-slate-600">
            ต้นทุนต่อตัว (Unit Cost · บาท) *
          </label>
          <input
            type="number"
            min="0"
            step="0.01"
            value={unitCostStr}
            onChange={(e) => setUnitCostStr(e.target.value)}
            placeholder="เช่น 85.00"
            className="wb-input mt-1 py-2 text-xs tabular-nums"
          />
        </div>

        <div className="sm:col-span-4">
          <label className="block text-[11px] font-medium text-slate-600">
            ราคาขายอ้างอิง (Sale Price · บาท)
          </label>
          <input
            type="number"
            min="0"
            step="0.01"
            value={salePriceStr}
            onChange={(e) => setSalePriceStr(e.target.value)}
            placeholder="ไม่บังคับ"
            className="wb-input mt-1 py-2 text-xs tabular-nums"
          />
        </div>

        <div className="flex items-end justify-end sm:col-span-4">
          <button
            type="submit"
            disabled={isSaving}
            className="wb-btn-primary w-full py-2 text-xs"
          >
            {isSaving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>บันทึกต้นทุนสินค้า</span>
          </button>
        </div>
      </div>

      {localError && (
        <p className="mt-2 text-xs font-medium text-rose-700">{localError}</p>
      )}
    </form>
  );
}

interface UnmatchedSkuCardBodyProps {
  row: AttentionLineRow;
  stockSkus: StockSkuWithProduct[];
  patterns: string[];
  colors: string[];
  onQuickAddToggle: (lineId: number, open: boolean) => void;
  onAddPattern: (name: string) => Promise<string>;
  onAddColor: (name: string) => Promise<string>;
  onAssign: AssignStockSkuFormProps['onSubmit'];
  onQuickAdd: QuickAddSkuFormProps['onQuickAdd'];
}

function UnmatchedSkuCardBody({
  row,
  stockSkus,
  patterns,
  colors,
  onQuickAddToggle,
  onAddPattern,
  onAddColor,
  onAssign,
  onQuickAdd,
}: UnmatchedSkuCardBodyProps) {
  const [mode, setMode] = useState<'assign' | 'quick_add'>(
    stockSkus.length > 0 ? 'assign' : 'quick_add',
  );

  useEffect(() => {
    onQuickAddToggle(row.id, mode === 'quick_add');
    return () => {
      onQuickAddToggle(row.id, false);
    };
  }, [mode, onQuickAddToggle, row.id]);

  if (mode === 'quick_add') {
    return (
      <QuickAddSkuForm
        row={row}
        patterns={patterns}
        colors={colors}
        hasExistingSkus={stockSkus.length > 0}
        onSwitchToAssign={() => setMode('assign')}
        onAddPattern={onAddPattern}
        onAddColor={onAddColor}
        onQuickAdd={onQuickAdd}
      />
    );
  }

  return (
    <AssignStockSkuForm
      row={row}
      stockSkus={stockSkus}
      onSwitchToQuickAdd={() => setMode('quick_add')}
      onSubmit={onAssign}
    />
  );
}

interface ConflictBannerState {
  updatedByName: string | null;
  message: string;
}

export function AttentionPage({ onResolved }: AttentionPageProps) {
  const [topTab, setTopTab] = useState<AttentionTopTab>('queue');
  const [activeFilter, setActiveFilter] = useState<IssueFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [aliasSearchQuery, setAliasSearchQuery] = useState('');

  const [lines, setLines] = useState<AttentionLineRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [stockSkus, setStockSkus] = useState<StockSkuWithProduct[]>([]);
  const [aliases, setAliases] = useState<SkuAliasRow[]>([]);
  const [patterns, setPatterns] = useState<string[]>(['(none)']);
  const [colors, setColors] = useState<string[]>([]);

  const [isLoading, setIsLoading] = useState(true);
  const [isReResolving, setIsReResolving] = useState(false);
  const [confirmDeleteAliasId, setConfirmDeleteAliasId] = useState<number | null>(null);
  const [deletingAliasId, setDeletingAliasId] = useState<number | null>(null);
  const [openQuickAddIds, setOpenQuickAddIds] = useState<Set<number>>(() => new Set());
  const [conflictBanner, setConflictBanner] = useState<ConflictBannerState | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) {
      setIsLoading(true);
      setErrorMsg(null);
    }
    try {
      const [
        attentionRows,
        productRows,
        skuRows,
        aliasRows,
        patternRows,
        colorRows,
      ] = await Promise.all([
        listNeedsAttentionLines(),
        listProducts(true),
        listStockSkus(),
        listSkuAliases(),
        listPatterns(),
        listColors(),
      ]);
      setLines(attentionRows);
      setProducts(productRows);
      setStockSkus(skuRows);
      setAliases(aliasRows);
      setPatterns(patternRows);
      setColors(colorRows);
    } catch (err) {
      if (!silent) {
        setErrorMsg(
          err instanceof Error
            ? `ไม่สามารถโหลดรายการรอตรวจสอบได้: ${err.message}`
            : 'ไม่สามารถโหลดรายการรอตรวจสอบได้',
        );
      }
    } finally {
      if (!silent) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSilentRefresh = useCallback(() => {
    return loadAll(true);
  }, [loadAll]);

  const handleQuickAddToggle = useCallback((lineId: number, open: boolean) => {
    setOpenQuickAddIds((prev) => {
      const has = prev.has(lineId);
      if (open && has) return prev;
      if (!open && !has) return prev;
      const next = new Set(prev);
      if (open) {
        next.add(lineId);
      } else {
        next.delete(lineId);
      }
      return next;
    });
  }, []);

  useLiveRefresh({
    onRefresh: handleSilentRefresh,
    isPaused:
      openQuickAddIds.size > 0 ||
      isReResolving ||
      confirmDeleteAliasId !== null ||
      deletingAliasId !== null ||
      conflictBanner !== null,
  });

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products],
  );

  const skuById = useMemo(
    () => new Map(stockSkus.map((s) => [s.id, s])),
    [stockSkus],
  );

  const issueCounts = useMemo(() => {
    let unmatchedSku = 0;
    let missingCost = 0;
    for (const line of lines) {
      if (line.issues.includes('unmatched_sku')) unmatchedSku += 1;
      if (line.issues.includes('missing_cost')) missingCost += 1;
    }
    return {
      all: lines.length,
      unmatched_sku: unmatchedSku,
      missing_cost: missingCost,
    };
  }, [lines]);

  const filteredLines = useMemo(() => {
    const q = normalizeMatchKey(searchQuery);
    return lines.filter((line) => {
      if (activeFilter !== 'all' && !line.issues.includes(activeFilter)) {
        return false;
      }
      if (!q) return true;
      const hay = normalizeMatchKey(
        `${line.order_id} ${line.channel} ${line.seller_sku_raw ?? ''} ${line.product_name_raw ?? ''} ${line.variation_raw ?? ''} ${line.sku_code ?? ''} ${line.product_code ?? ''}`,
      );
      return hay.includes(q);
    });
  }, [activeFilter, lines, searchQuery]);

  const filteredAliases = useMemo(() => {
    const q = normalizeMatchKey(aliasSearchQuery);
    if (!q) return aliases;
    return aliases.filter((alias) => {
      const sku = skuById.get(alias.stock_sku_id);
      const hay = normalizeMatchKey(
        `${alias.raw_value_norm} ${alias.channel ?? '*'} ${alias.match_type} ${sku?.sku_code ?? ''} ${sku?.product_code ?? ''} ${sku?.product_name ?? ''} ${sku?.color ?? ''}`,
      );
      return hay.includes(q);
    });
  }, [aliasSearchQuery, aliases, skuById]);

  const handleManualReResolve = async () => {
    setIsReResolving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const result = await reResolveAllUnresolvedLines();
      await loadAll();
      onResolved?.();
      if (result.skuUpdatedCount > 0 || result.costSyncedCount > 0) {
        setStatusMsg(formatRematchSummary('จับคู่รายการที่รอตรวจสอบใหม่แล้ว', result));
      } else {
        setStatusMsg('ตรวจสอบแล้ว ไม่พบรายการที่สามารถจับคู่อัตโนมัติเพิ่มได้ในขณะนี้');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `ไม่สามารถจับคู่ใหม่ได้: ${err.message}`
          : 'ไม่สามารถจับคู่ใหม่ได้',
      );
    } finally {
      setIsReResolving(false);
    }
  };

  const handleReloadLatest = async () => {
    setConflictBanner(null);
    setErrorMsg(null);
    await loadAll();
  };

  const handleAssignStockSku = async (payload: AssignLineToStockSkuInput) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setConflictBanner(null);
    try {
      const result = await assignLineToStockSku(payload);
      await loadAll();
      onResolved?.();

      const base = result.savedAlias
        ? 'ผูก Stock SKU และบันทึกกฎ SKU Alias ถาวรเรียบร้อยแล้ว'
        : 'ผูก Stock SKU เรียบร้อยแล้ว';
      setStatusMsg(formatRematchSummary(base, result.rematch));
    } catch (err) {
      if (isVersionConflictError(err)) {
        setConflictBanner({
          updatedByName: err.updatedByName,
          message: err.message,
        });
      }
      throw err;
    }
  };

  const handleQuickAddSku = async (payload: QuickAddProductSkuInput) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setConflictBanner(null);
    try {
      const result = await quickAddProductSkuAndResolve(payload);
      await loadAll();
      onResolved?.();

      const base = `สร้างและจับคู่ SKU ${result.stockSku.sku_code} เรียบร้อยแล้ว`;
      setStatusMsg(formatRematchSummary(base, result.rematch));
    } catch (err) {
      if (isVersionConflictError(err)) {
        setConflictBanner({
          updatedByName: err.updatedByName,
          message: err.message,
        });
      }
      throw err;
    }
  };

  const handleUpdateMissingCost = async (payload: UpdateProductCostInput) => {
    setErrorMsg(null);
    setStatusMsg(null);
    setConflictBanner(null);
    try {
      const result = await updateProductCostAndResolve(payload);
      await loadAll();
      onResolved?.();

      const base = `บันทึกต้นทุนสินค้า ${result.product.product_code} (฿${formatCurrency(payload.unit_cost)}) เรียบร้อยแล้ว`;
      setStatusMsg(formatRematchSummary(base, result.rematch));
    } catch (err) {
      if (isVersionConflictError(err)) {
        setConflictBanner({
          updatedByName: err.updatedByName,
          message: err.message,
        });
      }
      throw err;
    }
  };

  const handleAddPattern = async (name: string): Promise<string> => {
    const added = await createPattern(name);
    const names = await listPatterns();
    setPatterns(names);
    return added;
  };

  const handleAddColor = async (name: string): Promise<string> => {
    const added = await createColor(name);
    const names = await listColors();
    setColors(names);
    return added;
  };

  const handleDeleteAlias = async (alias: SkuAliasRow) => {
    setDeletingAliasId(alias.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await deleteSkuAlias(alias.id);
      setConfirmDeleteAliasId(null);
      setStatusMsg(`ลบกฎ SKU Alias "${alias.raw_value_norm}" เรียบร้อยแล้ว`);
      await loadAll();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? `ไม่สามารถลบกฎ Alias ได้: ${err.message}` : 'ไม่สามารถลบกฎ Alias ได้',
      );
    } finally {
      setDeletingAliasId(null);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Exception Queue & Mapping Rules"
        title="รายการรอตรวจสอบ (Needs Attention)"
        subtitle="จับคู่ Seller SKU ที่ไม่ตรงมาตรฐานเข้ากับ Stock SKU ตั้งต้นทุนสินค้า และจัดการกฎ SKU Alias ที่ระบบจำไว้"
        badge={
          <Badge variant={lines.length > 0 ? 'warning' : 'success'} dot>
            {lines.length > 0
              ? `รอตรวจสอบ ${formatNumber(lines.length)} รายการ`
              : 'ไม่มีรายการค้าง'}
          </Badge>
        }
        actions={
          <button
            type="button"
            disabled={isReResolving || isLoading}
            onClick={() => void handleManualReResolve()}
            className="wb-btn-secondary"
          >
            <RefreshCw
              className={`h-4 w-4 ${isReResolving ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>จับคู่ใหม่อัตโนมัติ</span>
          </button>
        }
        tabs={
          <SegmentedControl<AttentionTopTab>
            ariaLabel="โหมดหน้าจัดการรายการรอตรวจสอบ"
            value={topTab}
            onChange={setTopTab}
            options={[
              {
                value: 'queue',
                label: 'รายการรอตรวจสอบ',
                count: lines.length,
              },
              {
                value: 'aliases',
                label: 'กฎ SKU Alias ที่จำไว้',
                count: aliases.length,
              },
            ]}
          />
        }
      />

      {/* 409 VERSION_CONFLICT Banner */}
      {conflictBanner && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
            <div>
              <p className="font-semibold text-amber-950">
                พบการแก้ไขพร้อมกัน (Version Conflict)
              </p>
              <p className="mt-0.5 text-xs text-amber-900">
                รายการนี้ถูกแก้ไขโดย{' '}
                <span className="font-semibold">
                  {conflictBanner.updatedByName ?? 'ผู้ใช้อื่น'}
                </span>{' '}
                ก่อนที่คุณจะบันทึก กรุณาโหลดข้อมูลล่าสุดก่อนทำรายการใหม่
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleReloadLatest()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-amber-700"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reload Latest</span>
            </button>
            <button
              type="button"
              onClick={() => setConflictBanner(null)}
              className="shrink-0 text-xs font-medium text-amber-800 hover:text-amber-950"
            >
              ปิด
            </button>
          </div>
        </div>
      )}

      {/* Error / Status Alerts */}
      {errorMsg && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="shrink-0 text-xs font-medium text-rose-700 hover:text-rose-950"
          >
            ปิด
          </button>
        </div>
      )}

      {statusMsg && (
        <div
          role="status"
          className="flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-sm text-emerald-950"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
            <span>{statusMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="shrink-0 text-xs font-medium text-emerald-800 hover:text-emerald-950"
          >
            ปิด
          </button>
        </div>
      )}

      {/* SUB-TAB 1: QUEUE */}
      {topTab === 'queue' && (
        <div className="space-y-4">
          {/* Filter Tabs + Search */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl<IssueFilterTab>
              ariaLabel="กรองประเภทปัญหา"
              size="sm"
              value={activeFilter}
              onChange={setActiveFilter}
              options={[
                { value: 'all', label: 'ทั้งหมด', count: issueCounts.all },
                {
                  value: 'unmatched_sku',
                  label: 'SKU ไม่ตรงมาตรฐาน',
                  count: issueCounts.unmatched_sku,
                },
                {
                  value: 'missing_cost',
                  label: 'ยังไม่ตั้งต้นทุน',
                  count: issueCounts.missing_cost,
                },
              ]}
            />

            <div className="relative w-full sm:w-72">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ค้นหา Order ID, Seller SKU, ชื่อสินค้า..."
                className="wb-input py-2 pl-9 text-xs"
              />
            </div>
          </div>

          {/* Queue List */}
          {isLoading ? (
            <Card>
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>กำลังโหลดรายการรอตรวจสอบ...</span>
              </div>
            </Card>
          ) : filteredLines.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 className="h-5 w-5 text-emerald-600" />}
              title={
                lines.length === 0
                  ? 'ไม่มีรายการรอตรวจสอบแล้ว'
                  : 'ไม่พบรายการที่ตรงกับตัวกรอง'
              }
              description={
                lines.length === 0
                  ? 'คำสั่งซื้อทุกรายการจับคู่ Stock SKU และมีต้นทุนสินค้าครบถ้วนแล้ว'
                  : 'ลองล้างคำค้นหาหรือเปลี่ยนแท็บตัวกรองด้านบน'
              }
            />
          ) : (
            <div className="space-y-4">
              {filteredLines.map((row) => {
                const isUnmatchedSku = row.issues.includes('unmatched_sku');
                const isMissingCost = row.issues.includes('missing_cost');

                return (
                  <Card key={row.id} padding="md">
                    {/* Top Metadata Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {isUnmatchedSku && (
                          <Badge variant="warning" dot>
                            SKU ไม่ตรงมาตรฐาน
                          </Badge>
                        )}
                        {isMissingCost && (
                          <Badge variant="danger" dot>
                            ยังไม่ตั้งต้นทุน
                          </Badge>
                        )}
                        <span
                          className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${
                            row.channel === 'Shopee'
                              ? 'border border-orange-200/80 bg-orange-50 text-orange-800'
                              : 'bg-slate-900 text-white'
                          }`}
                        >
                          {row.channel}
                        </span>
                        <span className="font-mono text-xs font-medium text-slate-700">
                          #{row.order_id}
                        </span>
                        <span className="text-xs text-slate-400">·</span>
                        <span className="text-xs text-slate-500 tabular-nums">
                          {formatDateDisplay(row.order_date)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                        <Badge variant="neutral" size="md">
                          จำนวนสุทธิ {formatNumber(row.net_quantity)} ชิ้น
                          {row.returned_qty > 0
                            ? ` (สั่ง ${formatNumber(row.quantity)} / คืน ${formatNumber(row.returned_qty)})`
                            : ''}
                        </Badge>
                      </div>
                    </div>

                    {/* Raw Marketplace Fields */}
                    <div className="mt-3 grid gap-3 rounded-lg border border-slate-200/80 bg-slate-50/60 p-3 text-xs sm:grid-cols-12">
                      <div className="sm:col-span-3">
                        <span className="block text-[11px] font-medium text-slate-500">
                          Seller SKU (จากไฟล์)
                        </span>
                        <p className="mt-1 font-mono text-xs font-semibold text-slate-900 break-all">
                          {row.seller_sku_raw?.trim() ? (
                            row.seller_sku_raw
                          ) : (
                            <span className="font-sans font-normal text-slate-400">(ว่าง)</span>
                          )}
                        </p>
                      </div>

                      <div className="sm:col-span-6">
                        <span className="block text-[11px] font-medium text-slate-500">
                          ชื่อสินค้า (Product Name)
                        </span>
                        <p className="mt-1 text-xs font-medium text-slate-800 leading-relaxed">
                          {row.product_name_raw || '-'}
                        </p>
                      </div>

                      <div className="sm:col-span-3">
                        <span className="block text-[11px] font-medium text-slate-500">
                          ตัวเลือก (Variation)
                        </span>
                        <p className="mt-1 text-xs text-slate-700">
                          {row.variation_raw?.trim() || '-'}
                        </p>
                      </div>
                    </div>

                    {/* Inline Resolution Form */}
                    <div className="mt-3.5">
                      {isUnmatchedSku ? (
                        <UnmatchedSkuCardBody
                          row={row}
                          stockSkus={stockSkus}
                          patterns={patterns}
                          colors={colors}
                          onQuickAddToggle={handleQuickAddToggle}
                          onAddPattern={handleAddPattern}
                          onAddColor={handleAddColor}
                          onAssign={handleAssignStockSku}
                          onQuickAdd={handleQuickAddSku}
                        />
                      ) : isMissingCost ? (
                        <MissingCostForm
                          row={row}
                          productVersion={
                            row.product_id !== null
                              ? (productById.get(row.product_id)?.version ?? null)
                              : null
                          }
                          onSubmit={handleUpdateMissingCost}
                        />
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: SAVED SKU ALIASES */}
      {topTab === 'aliases' && (
        <Card
          title="กฎ SKU Alias ที่จำไว้ (Saved SKU Aliases)"
          subtitle="กฎเหล่านี้จะถูกใช้จับคู่ Seller SKU หรือชื่อสินค้าแบบตรงตัวเข้ากับ Stock SKU อัตโนมัติทุกครั้งที่นำเข้าไฟล์"
          headerBadge={
            <Badge variant="neutral">
              ทั้งหมด {formatNumber(aliases.length)} กฎ
            </Badge>
          }
          actions={
            <div className="relative w-64">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={aliasSearchQuery}
                onChange={(e) => setAliasSearchQuery(e.target.value)}
                placeholder="ค้นหากฎ / SKU เป้าหมาย..."
                className="wb-input py-1.5 pl-8 text-xs"
              />
            </div>
          }
          padding="none"
        >
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>กำลังโหลดกฎ SKU Alias...</span>
            </div>
          ) : filteredAliases.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<BookmarkCheck className="h-5 w-5" />}
                title={
                  aliases.length === 0
                    ? 'ยังไม่มีกฎ SKU Alias ที่บันทึกไว้'
                    : 'ไม่พบกฎ SKU Alias ที่ตรงกับคำค้นหา'
                }
                description={
                  aliases.length === 0
                    ? 'เมื่อคุณจับคู่รายการที่ไม่ตรงมาตรฐานในแท็บ "รายการรอตรวจสอบ" และติ๊ก "จำกฎ SKU Alias ถาวร" กฎจะมาแสดงที่นี่'
                    : 'ลองเปลี่ยนคำค้นหาใหม่'
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr>
                    <th className="wb-th">Stock SKU เป้าหมาย</th>
                    <th className="wb-th">ช่องทาง</th>
                    <th className="wb-th">ประเภทการจับคู่</th>
                    <th className="wb-th">ค่าที่จับคู่ (Normalized Raw Value)</th>
                    <th className="wb-th text-right">จัดการ</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAliases.map((alias) => {
                    const targetSku = skuById.get(alias.stock_sku_id);
                    const isConfirming = confirmDeleteAliasId === alias.id;
                    const isDeleting = deletingAliasId === alias.id;

                    return (
                      <tr key={alias.id} className="transition-colors hover:bg-slate-50/80">
                        <td className="wb-td">
                          {targetSku ? (
                            <div className="space-y-1">
                              <SkuCodePill
                                skuCode={targetSku.sku_code}
                                isCustom={targetSku.is_custom_sku === 1}
                              />
                              <p className="text-xs text-slate-500">
                                {targetSku.product_code}
                                {targetSku.pattern !== '(none)'
                                  ? ` · ${targetSku.pattern}`
                                  : ''}{' '}
                                · สี{targetSku.color}
                                {targetSku.product_name ? ` — ${targetSku.product_name}` : ''}
                              </p>
                            </div>
                          ) : (
                            <span className="font-mono text-xs text-slate-400">
                              SKU #{alias.stock_sku_id}
                            </span>
                          )}
                        </td>
                        <td className="wb-td">
                          {alias.channel && alias.channel !== '*' ? (
                            <span
                              className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${
                                alias.channel === 'Shopee'
                                  ? 'border border-orange-200/80 bg-orange-50 text-orange-800'
                                  : alias.channel === 'TikTok'
                                    ? 'bg-slate-900 text-white'
                                    : 'bg-slate-100 text-slate-800'
                              }`}
                            >
                              {alias.channel}
                            </span>
                          ) : (
                            <Badge variant="info">ทุกช่องทาง (*)</Badge>
                          )}
                        </td>
                        <td className="wb-td">
                          <Badge variant="neutral">
                            {alias.match_type === 'seller_sku'
                              ? 'Seller SKU'
                              : 'ชื่อสินค้า'}
                          </Badge>
                        </td>
                        <td className="wb-td max-w-[320px]">
                          <code className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-800 break-all">
                            {alias.raw_value_norm}
                          </code>
                        </td>
                        <td className="wb-td text-right">
                          {isConfirming ? (
                            <div className="inline-flex items-center gap-1.5">
                              <span className="text-xs font-medium text-rose-700">
                                ยืนยันลบ?
                              </span>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => void handleDeleteAlias(alias)}
                                className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                              >
                                {isDeleting && (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                )}
                                <span>ยืนยัน</span>
                              </button>
                              <button
                                type="button"
                                disabled={isDeleting}
                                onClick={() => setConfirmDeleteAliasId(null)}
                                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                              >
                                ยกเลิก
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteAliasId(alias.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>ลบกฎ</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
