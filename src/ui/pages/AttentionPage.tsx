import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Link2,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Tag,
} from 'lucide-react';
import {
  normalizeMatchKey,
  normalizePattern,
  type AttentionIssueType,
} from '../../core';
import {
  addColor,
  addPattern,
  listColors,
  listNeedsAttentionLines,
  listPatterns,
  listProducts,
  listStockSkus,
  type AttentionLineRow,
  type ProductRow,
  type SkuAliasMatchType,
  type StockSkuRow,
} from '../../db';
import {
  assignLineToProduct,
  quickAddProductAndResolve,
  resolveLineColor,
  type ReResolveResult,
} from '../../services';

export interface AttentionPageProps {
  onResolved?: () => void;
}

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
  if (rematch.productUpdatedCount > 0) {
    extras.push(`จับคู่สินค้าอัตโนมัติเพิ่ม ${rematch.productUpdatedCount} รายการ`);
  }
  if (rematch.colorUpdatedCount > 0) {
    extras.push(`จับคู่สีอัตโนมัติเพิ่ม ${rematch.colorUpdatedCount} รายการ`);
  }
  if (rematch.costSyncedCount > 0) {
    extras.push(`อัปเดตต้นทุนย้อนหลัง ${rematch.costSyncedCount} รายการ`);
  }
  if (extras.length === 0) return baseText;
  return `${baseText} (${extras.join(' · ')})`;
}

interface AssignProductFormProps {
  row: AttentionLineRow;
  products: ProductRow[];
  onSubmit: (payload: {
    lineId: number;
    productId: number;
    saveSkuAlias: boolean;
    aliasMatchType: SkuAliasMatchType;
    channelScope: string | null;
    sellerSkuRaw: string | null;
    productNameRaw: string | null;
  }) => Promise<void>;
}

function AssignProductForm({ row, products, onSubmit }: AssignProductFormProps) {
  const hasSellerSku = normalizeMatchKey(row.seller_sku_raw).length > 0;
  const hasProductName = normalizeMatchKey(row.product_name_raw).length > 0;
  const canSaveAlias = hasSellerSku || hasProductName;

  const [productQuery, setProductQuery] = useState('');
  const [selectedProductId, setSelectedProductId] = useState<string>('');
  const [saveSkuAlias, setSaveSkuAlias] = useState<boolean>(canSaveAlias);
  const [matchType, setMatchType] = useState<SkuAliasMatchType>(
    hasSellerSku ? 'seller_sku' : 'product_name',
  );
  const [channelScope, setChannelScope] = useState<'channel' | 'all'>('channel');
  const [isSaving, setIsSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const filteredProducts = useMemo(() => {
    const q = normalizeMatchKey(productQuery);
    if (!q) return products;
    return products.filter((p) => {
      const hay = normalizeMatchKey(
        `${p.product_code} ${p.pattern} ${p.name}`,
      );
      return hay.includes(q);
    });
  }, [products, productQuery]);

  const effectiveSelectedId = useMemo(() => {
    if (
      selectedProductId &&
      filteredProducts.some((p) => String(p.id) === selectedProductId)
    ) {
      return selectedProductId;
    }
    return filteredProducts[0] ? String(filteredProducts[0].id) : '';
  }, [filteredProducts, selectedProductId]);

  const aliasPreview = useMemo(() => {
    if (!saveSkuAlias) return '';
    return matchType === 'seller_sku'
      ? normalizeMatchKey(row.seller_sku_raw)
      : normalizeMatchKey(row.product_name_raw);
  }, [matchType, row.product_name_raw, row.seller_sku_raw, saveSkuAlias]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const productIdNum = Number(effectiveSelectedId);
    if (!Number.isInteger(productIdNum) || productIdNum <= 0) {
      setLocalError('กรุณาเลือกสินค้าที่ต้องการผูก');
      return;
    }

    setLocalError(null);
    setIsSaving(true);
    try {
      await onSubmit({
        lineId: row.id,
        productId: productIdNum,
        saveSkuAlias: canSaveAlias && saveSkuAlias,
        aliasMatchType: matchType,
        channelScope: channelScope === 'channel' ? row.channel : null,
        sellerSkuRaw: row.seller_sku_raw,
        productNameRaw: row.product_name_raw,
      });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'ไม่สามารถผูกสินค้าได้');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-lg border border-stone-200 bg-stone-50/70 p-3.5"
    >
      <div className="flex items-center gap-2 text-xs font-semibold text-stone-800">
        <Link2 className="h-4 w-4 text-stone-600" />
        <span>ผูกกับสินค้าในแค็ตตาล็อก (Assign Product)</span>
      </div>

      {products.length === 0 ? (
        <p className="mt-2 text-xs text-amber-800">
          ยังไม่มีสินค้าในแค็ตตาล็อก กรุณาเพิ่มสินค้าในหน้ารายการสินค้าก่อน
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="grid gap-2.5 sm:grid-cols-12">
            <div className="sm:col-span-4">
              <input
                type="text"
                value={productQuery}
                onChange={(e) => setProductQuery(e.target.value)}
                placeholder="ค้นหารหัส / ลาย / ชื่อ..."
                className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 focus:border-stone-500 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-8">
              <select
                value={effectiveSelectedId}
                onChange={(e) => setSelectedProductId(e.target.value)}
                className="w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 focus:border-stone-500 focus:outline-none"
              >
                {filteredProducts.length === 0 ? (
                  <option value="">ไม่พบสินค้าที่ตรงกับคำค้นหา</option>
                ) : (
                  filteredProducts.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.product_code} ({p.pattern})
                      {p.name ? ` — ${p.name}` : ''}
                      {p.unit_cost != null
                        ? ` · ทุน ฿${formatCurrency(p.unit_cost)}`
                        : ' · ยังไม่ตั้งต้นทุน'}
                      {p.status === 'inactive' ? ' [ปิดใช้งาน]' : ''}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div className="rounded-md border border-stone-200 bg-white px-3 py-2.5">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-stone-800">
              <input
                type="checkbox"
                checked={canSaveAlias && saveSkuAlias}
                disabled={!canSaveAlias}
                onChange={(e) => setSaveSkuAlias(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-stone-300 text-stone-900 focus:ring-stone-600"
              />
              <span>จำกฎ SKU Alias ถาวร (นำเข้าครั้งต่อไปจับคู่ให้อัตโนมัติ)</span>
            </label>

            {!canSaveAlias && (
              <p className="mt-1 text-[11px] text-stone-500">
                รายการนี้ไม่มีทั้ง Seller SKU และชื่อสินค้า จึงไม่สามารถสร้างกฎ Alias ได้
              </p>
            )}

            {canSaveAlias && saveSkuAlias && (
              <div className="mt-2.5 grid gap-2.5 border-t border-stone-100 pt-2.5 sm:grid-cols-2">
                <div>
                  <span className="block text-[11px] font-medium text-stone-500">
                    จับคู่จากคอลัมน์
                  </span>
                  <div className="mt-1 flex flex-wrap gap-3 text-xs text-stone-800">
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
                  <span className="block text-[11px] font-medium text-stone-500">
                    ขอบเขตช่องทาง
                  </span>
                  <div className="mt-1 flex flex-wrap gap-3 text-xs text-stone-800">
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
                      <span>ทุกช่องทาง</span>
                    </label>
                  </div>
                </div>

                {aliasPreview && (
                  <p className="text-[11px] text-stone-500 sm:col-span-2">
                    คีย์ที่จดจำ: <code className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-stone-800">{aliasPreview}</code>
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
              className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSaving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              <span>ผูกสินค้าและบันทึก</span>
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

interface QuickAddCostFormProps {
  row: AttentionLineRow;
  patterns: string[];
  products: ProductRow[];
  onAddPattern: (name: string) => Promise<string>;
  onQuickAdd: (payload: {
    product_code: string;
    pattern: string;
    name: string;
    unit_cost: number;
    sale_price: number | null;
  }) => Promise<void>;
  onAssignExisting: (payload: {
    lineId: number;
    productId: number;
    saveSkuAlias: boolean;
    aliasMatchType: SkuAliasMatchType;
    channelScope: string | null;
    sellerSkuRaw: string | null;
    productNameRaw: string | null;
  }) => Promise<void>;
}

function QuickAddCostForm({
  row,
  patterns,
  products,
  onAddPattern,
  onQuickAdd,
  onAssignExisting,
}: QuickAddCostFormProps) {
  const existingProductMode = row.product_id !== null;
  const [useAssignFallback, setUseAssignFallback] = useState(false);

  const initialCode = row.product_code ?? row.parsed_code ?? '';
  const initialPattern = normalizePattern(row.pattern ?? row.parsed_pattern);
  const initialName = row.product_name ?? row.product_name_raw ?? '';

  const [productCode, setProductCode] = useState(initialCode);
  const [pattern, setPattern] = useState(initialPattern);
  const [name, setName] = useState(initialName);
  const [unitCostStr, setUnitCostStr] = useState(
    row.unit_cost != null ? String(row.unit_cost) : '',
  );
  const [salePriceStr, setSalePriceStr] = useState(
    row.sale_price != null ? String(row.sale_price) : '',
  );

  const [showNewPatternInput, setShowNewPatternInput] = useState(false);
  const [newPatternName, setNewPatternName] = useState('');
  const [isAddingPattern, setIsAddingPattern] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const patternOptions = useMemo(() => {
    const set = new Set<string>(patterns);
    if (pattern) set.add(pattern);
    return Array.from(set);
  }, [pattern, patterns]);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedCode = productCode.trim();
    if (!trimmedCode) {
      setLocalError('กรุณาระบุรหัสสินค้า (Product Code)');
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
        setLocalError('ราคาขาย (Catalog Sale Price) ต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
        return;
      }
      parsedSalePrice = val;
    }

    setLocalError(null);
    setIsSaving(true);
    try {
      await onQuickAdd({
        product_code: trimmedCode,
        pattern: normalizePattern(pattern),
        name: name.trim(),
        unit_cost: parsedCost,
        sale_price: parsedSalePrice,
      });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'ไม่สามารถบันทึกสินค้าได้');
    } finally {
      setIsSaving(false);
    }
  };

  if (!existingProductMode && useAssignFallback) {
    return (
      <div className="space-y-2">
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setUseAssignFallback(false)}
            className="text-xs font-medium text-stone-600 underline hover:text-stone-900"
          >
            กลับไปเพิ่มสินค้าใหม่ / ตั้งต้นทุนด่วน
          </button>
        </div>
        <AssignProductForm
          row={row}
          products={products}
          onSubmit={onAssignExisting}
        />
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-lg border border-stone-200 bg-stone-50/70 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-stone-800">
          <Tag className="h-4 w-4 text-amber-700" />
          <span>
            {existingProductMode
              ? 'ตั้งต้นทุนสินค้า (Update Unit Cost)'
              : 'เพิ่มสินค้าด่วนและตั้งต้นทุน (Quick-Add Product)'}
          </span>
        </div>

        {!existingProductMode && products.length > 0 && (
          <button
            type="button"
            onClick={() => setUseAssignFallback(true)}
            className="text-xs font-medium text-stone-600 underline hover:text-stone-900"
          >
            หรือผูกกับสินค้าที่มีอยู่แล้ว
          </button>
        )}
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-12">
        <div className="sm:col-span-3">
          <label className="block text-[11px] font-medium text-stone-600">
            รหัสสินค้า (Code)
          </label>
          <input
            type="text"
            value={productCode}
            disabled={existingProductMode}
            onChange={(e) => setProductCode(e.target.value)}
            placeholder="เช่น 3941"
            className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 font-mono text-xs text-stone-900 focus:border-stone-500 focus:outline-none disabled:bg-stone-100 disabled:text-stone-600"
          />
        </div>

        <div className="sm:col-span-4">
          <div className="flex items-center justify-between">
            <label className="block text-[11px] font-medium text-stone-600">
              ลายผ้า (Pattern)
            </label>
            {!existingProductMode && (
              <button
                type="button"
                onClick={() => setShowNewPatternInput((v) => !v)}
                className="text-[11px] font-medium text-stone-700 hover:text-stone-950"
              >
                {showNewPatternInput ? 'ปิด' : '+ เพิ่มลาย'}
              </button>
            )}
          </div>
          <select
            value={pattern}
            disabled={existingProductMode}
            onChange={(e) => setPattern(e.target.value)}
            className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 focus:border-stone-500 focus:outline-none disabled:bg-stone-100 disabled:text-stone-600"
          >
            {patternOptions.map((pat) => (
              <option key={pat} value={pat}>
                {pat}
              </option>
            ))}
          </select>

          {showNewPatternInput && !existingProductMode && (
            <div className="mt-1.5 flex gap-1.5">
              <input
                type="text"
                value={newPatternName}
                onChange={(e) => setNewPatternName(e.target.value)}
                placeholder="ชื่อลายใหม่"
                className="w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs"
              />
              <button
                type="button"
                disabled={isAddingPattern || !newPatternName.trim()}
                onClick={() => void handleCreatePattern()}
                className="shrink-0 rounded bg-stone-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-stone-900 disabled:opacity-50"
              >
                เพิ่ม
              </button>
            </div>
          )}
        </div>

        <div className="sm:col-span-5">
          <label className="block text-[11px] font-medium text-stone-600">
            ชื่อสินค้า (ไม่บังคับ)
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="ชื่อเรียกสินค้า"
            className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 focus:border-stone-500 focus:outline-none"
          />
        </div>

        <div className="sm:col-span-4">
          <label className="block text-[11px] font-medium text-stone-600">
            ต้นทุนต่อตัว (Unit Cost · บาท) *
          </label>
          <input
            type="number"
            min="0"
            step="0.01"
            value={unitCostStr}
            onChange={(e) => setUnitCostStr(e.target.value)}
            placeholder="เช่น 85.00"
            className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 tabular-nums focus:border-stone-500 focus:outline-none"
          />
        </div>

        <div className="sm:col-span-4">
          <label className="block text-[11px] font-medium text-stone-600">
            ราคาขายอ้างอิง (Sale Price · บาท)
          </label>
          <input
            type="number"
            min="0"
            step="0.01"
            value={salePriceStr}
            onChange={(e) => setSalePriceStr(e.target.value)}
            placeholder="ไม่บังคับ"
            className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 tabular-nums focus:border-stone-500 focus:outline-none"
          />
        </div>

        <div className="flex items-end justify-end sm:col-span-4">
          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-medium text-white shadow-2xs transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSaving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            <span>
              {existingProductMode ? 'บันทึกต้นทุนสินค้า' : 'เพิ่มสินค้าและตั้งต้นทุน'}
            </span>
          </button>
        </div>
      </div>

      {localError && (
        <p className="mt-2 text-xs font-medium text-rose-700">{localError}</p>
      )}
    </form>
  );
}

interface MapColorFormProps {
  row: AttentionLineRow;
  colors: string[];
  productStockColors: string[];
  onAddColor: (name: string) => Promise<string>;
  onSubmit: (payload: {
    lineId: number;
    productId: number;
    color: string;
    variationRaw: string | null;
    saveColorAlias: boolean;
  }) => Promise<void>;
}

function MapColorForm({
  row,
  colors,
  productStockColors,
  onAddColor,
  onSubmit,
}: MapColorFormProps) {
  const hasVariationText = normalizeMatchKey(row.variation_raw).length > 0;
  const [selectedColor, setSelectedColor] = useState<string>(colors[0] ?? '');
  const [saveColorAlias, setSaveColorAlias] = useState<boolean>(hasVariationText);

  const [showNewColorInput, setShowNewColorInput] = useState(false);
  const [newColorName, setNewColorName] = useState('');
  const [isAddingColor, setIsAddingColor] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const effectiveColor = useMemo(() => {
    if (selectedColor && colors.includes(selectedColor)) {
      return selectedColor;
    }
    return colors[0] ?? '';
  }, [colors, selectedColor]);

  const handleCreateColor = async () => {
    const trimmed = newColorName.trim();
    if (!trimmed) return;
    setIsAddingColor(true);
    setLocalError(null);
    try {
      const added = await onAddColor(trimmed);
      setSelectedColor(added);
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
    if (row.product_id === null) {
      setLocalError('ต้องผูกสินค้าให้รายการนี้ก่อนจับคู่สี');
      return;
    }
    if (!effectiveColor) {
      setLocalError('กรุณาเลือกสีหรือเพิ่มสีใหม่');
      return;
    }

    setLocalError(null);
    setIsSaving(true);
    try {
      await onSubmit({
        lineId: row.id,
        productId: row.product_id,
        color: effectiveColor,
        variationRaw: row.variation_raw,
        saveColorAlias: hasVariationText && saveColorAlias,
      });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'ไม่สามารถจับคู่สีได้');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-lg border border-sky-200 bg-sky-50/50 p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-sky-950">
          <Palette className="h-4 w-4 text-sky-700" />
          <span>จับคู่สีเพื่อตัดสต็อก (Map Color)</span>
        </div>
        <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-medium text-sky-900">
          ไม่บล็อกยอดต้นทุน COGS แต่รอจับคู่สีเพื่อตัดสต็อก
        </span>
      </div>

      {productStockColors.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-stone-600">
          <span>สีที่มี Stock SKU แล้ว:</span>
          {productStockColors.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setSelectedColor(c)}
              className={`rounded-full border px-2 py-0.5 transition ${
                effectiveColor === c
                  ? 'border-sky-600 bg-sky-600 text-white'
                  : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      )}

      <div className="mt-3 grid gap-3 sm:grid-cols-12">
        <div className="sm:col-span-5">
          <div className="flex items-center justify-between">
            <label className="block text-[11px] font-medium text-stone-600">
              สีมาตรฐาน (Canonical Color)
            </label>
            <button
              type="button"
              onClick={() => setShowNewColorInput((v) => !v)}
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-sky-800 hover:text-sky-950"
            >
              <Plus className="h-3 w-3" />
              <span>เพิ่มสีใหม่</span>
            </button>
          </div>
          <select
            value={effectiveColor}
            onChange={(e) => setSelectedColor(e.target.value)}
            className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-2.5 py-2 text-xs text-stone-900 focus:border-stone-500 focus:outline-none"
          >
            {colors.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          {showNewColorInput && (
            <div className="mt-1.5 flex gap-1.5">
              <input
                type="text"
                value={newColorName}
                onChange={(e) => setNewColorName(e.target.value)}
                placeholder="ชื่อสีใหม่ เช่น ครีม"
                className="w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs"
              />
              <button
                type="button"
                disabled={isAddingColor || !newColorName.trim()}
                onClick={() => void handleCreateColor()}
                className="shrink-0 rounded bg-sky-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-800 disabled:opacity-50"
              >
                เพิ่ม
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-col justify-center sm:col-span-4">
          <label className="flex cursor-pointer items-start gap-2 rounded-md border border-stone-200 bg-white px-2.5 py-2 text-xs text-stone-800">
            <input
              type="checkbox"
              checked={hasVariationText && saveColorAlias}
              disabled={!hasVariationText}
              onChange={(e) => setSaveColorAlias(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 rounded border-stone-300 text-sky-700 focus:ring-sky-600"
            />
            <div>
              <span className="font-medium">จำกฎ Color Alias ถาวร</span>
              <p className="text-[11px] text-stone-500">
                {hasVariationText
                  ? `จับคู่ "${normalizeMatchKey(row.variation_raw)}" → ${effectiveColor || '-'}`
                  : 'ข้อความตัวเลือกว่าง จึงบันทึก Alias ไม่ได้'}
              </p>
            </div>
          </label>
        </div>

        <div className="flex items-end justify-end sm:col-span-3">
          <button
            type="submit"
            disabled={isSaving || !effectiveColor}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-2 text-xs font-medium text-white shadow-2xs transition hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSaving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            <span>จับคู่สี</span>
          </button>
        </div>
      </div>

      {localError && (
        <p className="mt-2 text-xs font-medium text-rose-700">{localError}</p>
      )}
    </form>
  );
}

export function AttentionPage({ onResolved }: AttentionPageProps) {
  const [allLines, setAllLines] = useState<AttentionLineRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [patterns, setPatterns] = useState<string[]>([]);
  const [colors, setColors] = useState<string[]>([]);
  const [stockSkus, setStockSkus] = useState<StockSkuRow[]>([]);

  const [activeTab, setActiveTab] = useState<IssueFilterTab>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const [linesRes, productsRes, patternsRes, colorsRes, skusRes] =
        await Promise.all([
          listNeedsAttentionLines(undefined),
          listProducts(true),
          listPatterns(),
          listColors(),
          listStockSkus(),
        ]);
      setAllLines(linesRes);
      setProducts(productsRes);
      setPatterns(patternsRes);
      setColors(colorsRes);
      setStockSkus(skusRes);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `ไม่สามารถโหลดรายการรอตรวจสอบได้: ${err.message}`
          : 'ไม่สามารถโหลดรายการรอตรวจสอบได้',
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const counts = useMemo(() => {
    let noCode = 0;
    let missingProductOrCost = 0;
    let unmatchedColor = 0;
    for (const line of allLines) {
      if (line.issues.includes('no_product_code')) noCode += 1;
      if (line.issues.includes('missing_product_or_cost')) missingProductOrCost += 1;
      if (line.issues.includes('unmatched_color')) unmatchedColor += 1;
    }
    return {
      all: allLines.length,
      no_product_code: noCode,
      missing_product_or_cost: missingProductOrCost,
      unmatched_color: unmatchedColor,
    };
  }, [allLines]);

  const stockColorsByProductId = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const sku of stockSkus) {
      const arr = map.get(sku.product_id) ?? [];
      if (!arr.includes(sku.color)) {
        arr.push(sku.color);
      }
      map.set(sku.product_id, arr);
    }
    return map;
  }, [stockSkus]);

  const filteredLines = useMemo(() => {
    const q = normalizeMatchKey(searchQuery);
    return allLines.filter((line) => {
      if (activeTab !== 'all' && !line.issues.includes(activeTab)) {
        return false;
      }
      if (!q) return true;
      const hay = normalizeMatchKey(
        `${line.channel} ${line.order_id} ${line.seller_sku_raw ?? ''} ${line.product_name_raw} ${line.variation_raw ?? ''} ${line.parsed_code ?? ''} ${line.parsed_pattern}`,
      );
      return hay.includes(q);
    });
  }, [activeTab, allLines, searchQuery]);

  const handleAddPattern = async (name: string): Promise<string> => {
    const added = await addPattern(name);
    setPatterns((prev) => (prev.includes(added) ? prev : [...prev, added]));
    return added;
  };

  const handleAddColor = async (name: string): Promise<string> => {
    const added = await addColor(name);
    setColors((prev) => (prev.includes(added) ? prev : [...prev, added]));
    return added;
  };

  const handleQuickAdd = async (payload: {
    product_code: string;
    pattern: string;
    name: string;
    unit_cost: number;
    sale_price: number | null;
  }) => {
    const res = await quickAddProductAndResolve(payload);
    const label = `${res.product.product_code} (${res.product.pattern})`;
    const base = res.created
      ? `เพิ่มสินค้า ${label} และตั้งต้นทุนเรียบร้อยแล้ว`
      : `อัปเดตต้นทุนสินค้า ${label} เรียบร้อยแล้ว`;
    setStatusMsg(formatRematchSummary(base, res.rematch));
    await loadAll();
    onResolved?.();
  };

  const handleAssignProduct = async (payload: {
    lineId: number;
    productId: number;
    saveSkuAlias: boolean;
    aliasMatchType: SkuAliasMatchType;
    channelScope: string | null;
    sellerSkuRaw: string | null;
    productNameRaw: string | null;
  }) => {
    const res = await assignLineToProduct(payload);
    const aliasText = res.savedAlias ? ' พร้อมบันทึกกฎ SKU Alias ถาวร' : '';
    setStatusMsg(formatRematchSummary(`ผูกสินค้าเรียบร้อยแล้ว${aliasText}`, res.rematch));
    await loadAll();
    onResolved?.();
  };

  const handleResolveColor = async (payload: {
    lineId: number;
    productId: number;
    color: string;
    variationRaw: string | null;
    saveColorAlias: boolean;
  }) => {
    const res = await resolveLineColor(payload);
    const parts: string[] = [`จับคู่สี "${res.stockSku.color}" เรียบร้อยแล้ว`];
    if (res.createdStockSku) {
      parts.push('สร้าง Stock SKU ใหม่อัตโนมัติ');
    }
    if (res.savedAlias) {
      parts.push('บันทึกกฎ Color Alias ถาวร');
    }
    setStatusMsg(formatRematchSummary(parts.join(' · '), res.rematch));
    await loadAll();
    onResolved?.();
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">
            รายการรอตรวจสอบ (Needs Attention)
          </h1>
          <p className="mt-1 text-sm text-stone-600">
            จัดการรายการขายที่ยังจับคู่สินค้า ตั้งต้นทุน หรือจับคู่สีไม่ได้ เพื่อให้ยอดต้นทุน COGS และสต็อกครบถ้วน
          </p>
        </div>

        <button
          type="button"
          disabled={isLoading}
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-2 rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-sm font-medium text-stone-700 shadow-2xs hover:bg-stone-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          <span>รีเฟรช</span>
        </button>
      </div>

      {/* Zero PII Notice */}
      <div className="flex items-center gap-2.5 rounded-lg border border-stone-200 bg-stone-50 px-3.5 py-2 text-xs text-stone-600">
        <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" />
        <span>
          แสดงเฉพาะข้อมูลคำสั่งซื้อและรายละเอียดสินค้าเท่านั้น — ไม่จัดเก็บและไม่แสดงข้อมูลผู้ซื้อ
        </span>
      </div>

      {/* Filter Tabs */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => setActiveTab('all')}
          className={`rounded-xl border p-3.5 text-left transition ${
            activeTab === 'all'
              ? 'border-stone-900 bg-stone-900 text-white shadow-xs'
              : 'border-stone-200 bg-white text-stone-800 hover:border-stone-300 hover:bg-stone-50'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium opacity-85">ทั้งหมด</span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                activeTab === 'all'
                  ? 'bg-white/20 text-white'
                  : 'bg-stone-100 text-stone-800'
              }`}
            >
              {formatNumber(counts.all)}
            </span>
          </div>
          <p className="mt-1 text-sm font-semibold">ทุกรายการค้างตรวจ</p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('no_product_code')}
          className={`rounded-xl border p-3.5 text-left transition ${
            activeTab === 'no_product_code'
              ? 'border-rose-700 bg-rose-700 text-white shadow-xs'
              : 'border-stone-200 bg-white text-stone-800 hover:border-rose-200 hover:bg-rose-50/40'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium opacity-85">ไม่มีรหัสสินค้า</span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                activeTab === 'no_product_code'
                  ? 'bg-white/20 text-white'
                  : 'bg-rose-50 text-rose-800'
              }`}
            >
              {formatNumber(counts.no_product_code)}
            </span>
          </div>
          <p className="mt-1 text-sm font-semibold">SKU ว่าง / ไม่มีรหัสนำหน้า</p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('missing_product_or_cost')}
          className={`rounded-xl border p-3.5 text-left transition ${
            activeTab === 'missing_product_or_cost'
              ? 'border-amber-600 bg-amber-600 text-white shadow-xs'
              : 'border-stone-200 bg-white text-stone-800 hover:border-amber-200 hover:bg-amber-50/40'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium opacity-85">
              ยังไม่ผูกสินค้า / ยังไม่ตั้งต้นทุน
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                activeTab === 'missing_product_or_cost'
                  ? 'bg-white/20 text-white'
                  : 'bg-amber-50 text-amber-800'
              }`}
            >
              {formatNumber(counts.missing_product_or_cost)}
            </span>
          </div>
          <p className="mt-1 text-sm font-semibold">รอเพิ่มสินค้าหรือใส่ต้นทุน</p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('unmatched_color')}
          className={`rounded-xl border p-3.5 text-left transition ${
            activeTab === 'unmatched_color'
              ? 'border-sky-700 bg-sky-700 text-white shadow-xs'
              : 'border-stone-200 bg-white text-stone-800 hover:border-sky-200 hover:bg-sky-50/40'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium opacity-85">ยังไม่จับคู่สี</span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                activeTab === 'unmatched_color'
                  ? 'bg-white/20 text-white'
                  : 'bg-sky-50 text-sky-800'
              }`}
            >
              {formatNumber(counts.unmatched_color)}
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-snug opacity-90">
            ไม่บล็อกยอดต้นทุน COGS แต่รอจับคู่สีเพื่อตัดสต็อก
          </p>
        </button>
      </div>

      {/* Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-stone-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="ค้นหา Order ID, Seller SKU, ชื่อสินค้า หรือตัวเลือก..."
            className="w-full rounded-lg border border-stone-300 bg-white py-2 pr-3 pl-9 text-sm text-stone-900 shadow-2xs focus:border-stone-500 focus:outline-none"
          />
        </div>
        <span className="text-xs text-stone-500 tabular-nums">
          กำลังแสดง {formatNumber(filteredLines.length)} จาก {formatNumber(allLines.length)} รายการ
        </span>
      </div>

      {/* Feedback Banners */}
      {errorMsg && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-xs font-medium text-rose-700 hover:text-rose-950"
          >
            ปิด
          </button>
        </div>
      )}

      {statusMsg && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <span>{statusMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="text-xs font-medium text-emerald-800 hover:text-emerald-950"
          >
            ปิด
          </button>
        </div>
      )}

      {/* List */}
      {isLoading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-stone-200 bg-white py-14 text-sm text-stone-500">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span>กำลังโหลดรายการรอตรวจสอบ...</span>
        </div>
      ) : filteredLines.length === 0 ? (
        <div className="rounded-xl border border-dashed border-stone-300 bg-white py-14 text-center">
          <CheckCircle2 className="mx-auto h-9 w-9 text-emerald-600" />
          <p className="mt-2.5 text-base font-semibold text-stone-900">
            {allLines.length === 0
              ? 'ไม่มีรายการรอตรวจสอบแล้ว'
              : 'ไม่พบรายการในตัวกรองนี้'}
          </p>
          <p className="mt-1 text-sm text-stone-500">
            {allLines.length === 0
              ? 'ยอดขายทั้งหมดจับคู่สินค้า ต้นทุน และสีเรียบร้อยแล้ว'
              : 'ลองเปลี่ยนแท็บปัญหาหรือล้างคำค้นหา'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredLines.map((row) => {
            const hasNoCode = row.issues.includes('no_product_code');
            const hasMissingProductOrCost = row.issues.includes(
              'missing_product_or_cost',
            );
            const hasUnmatchedColor = row.issues.includes('unmatched_color');
            const productStockColors =
              row.product_id !== null
                ? (stockColorsByProductId.get(row.product_id) ?? [])
                : [];

            return (
              <article
                key={row.id}
                className="rounded-xl border border-stone-200 bg-white p-4 shadow-xs"
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={`rounded-md px-2 py-0.5 font-semibold ${
                        row.channel === 'Shopee'
                          ? 'bg-orange-100 text-orange-800'
                          : 'bg-stone-900 text-white'
                      }`}
                    >
                      {row.channel}
                    </span>
                    <span className="font-mono font-semibold text-stone-900">
                      {row.order_id}
                    </span>
                    <span className="text-stone-400">·</span>
                    <span className="text-stone-600 tabular-nums">
                      {formatDateDisplay(row.order_date)}
                    </span>
                    <span className="text-stone-400">·</span>
                    <span className="rounded bg-stone-100 px-2 py-0.5 text-stone-700">
                      {row.order_status_raw || '-'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-stone-100 px-2.5 py-1 text-xs font-semibold text-stone-900 tabular-nums">
                      สุทธิ {formatNumber(row.net_quantity)} ชิ้น
                      {row.returned_qty > 0
                        ? ` (สั่ง ${formatNumber(row.quantity)} / คืน ${formatNumber(row.returned_qty)})`
                        : ''}
                    </span>

                    {hasNoCode && (
                      <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-medium text-rose-800">
                        ไม่มีรหัสสินค้า
                      </span>
                    )}
                    {hasMissingProductOrCost && (
                      <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                        {row.product_id === null ? 'ยังไม่ผูกสินค้า' : 'ยังไม่ตั้งต้นทุน'}
                      </span>
                    )}
                    {hasUnmatchedColor && (
                      <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-medium text-sky-900">
                        ยังไม่จับคู่สี (ไม่บล็อก COGS)
                      </span>
                    )}
                  </div>
                </div>

                {/* Raw Line Fields (Zero PII) */}
                <div className="mt-3 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <span className="block text-[11px] font-medium text-stone-500">
                      Seller SKU (ดิบ)
                    </span>
                    <span className="mt-0.5 block font-mono text-stone-900">
                      {row.seller_sku_raw || <em className="text-stone-400">(ว่าง)</em>}
                    </span>
                  </div>

                  <div>
                    <span className="block text-[11px] font-medium text-stone-500">
                      ชื่อสินค้า (จากแพลตฟอร์ม)
                    </span>
                    <span className="mt-0.5 block text-stone-900">
                      {row.product_name_raw || '-'}
                    </span>
                  </div>

                  <div>
                    <span className="block text-[11px] font-medium text-stone-500">
                      ตัวเลือก (Variation)
                    </span>
                    <span className="mt-0.5 block text-stone-900">
                      {row.variation_raw || <em className="text-stone-400">(ว่าง)</em>}
                    </span>
                  </div>

                  <div>
                    <span className="block text-[11px] font-medium text-stone-500">
                      รหัส / ลายที่แยกได้
                    </span>
                    <span className="mt-0.5 block font-mono text-stone-900">
                      {row.parsed_code ?? '(ไม่มี)'} · {row.parsed_pattern}
                    </span>
                  </div>
                </div>

                {row.product_id !== null && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-md bg-stone-50 px-3 py-1.5 text-xs text-stone-700">
                    <span className="font-medium text-stone-600">สินค้าที่ผูกอยู่:</span>
                    <span className="font-mono font-semibold text-stone-900">
                      {row.product_code} ({row.pattern})
                    </span>
                    {row.product_name && <span>— {row.product_name}</span>}
                    <span className="text-stone-400">·</span>
                    <span className="tabular-nums">
                      {row.unit_cost != null
                        ? `ต้นทุน ฿${formatCurrency(row.unit_cost)}`
                        : 'ยังไม่ตั้งต้นทุน'}
                    </span>
                  </div>
                )}

                {/* Resolution Actions */}
                <div className="mt-3.5 space-y-3">
                  {hasNoCode && (
                    <AssignProductForm
                      key={`assign-${row.id}`}
                      row={row}
                      products={products}
                      onSubmit={handleAssignProduct}
                    />
                  )}

                  {hasMissingProductOrCost && (
                    <QuickAddCostForm
                      key={`quickadd-${row.id}-${row.product_id ?? 'none'}`}
                      row={row}
                      patterns={patterns}
                      products={products}
                      onAddPattern={handleAddPattern}
                      onQuickAdd={handleQuickAdd}
                      onAssignExisting={handleAssignProduct}
                    />
                  )}

                  {hasUnmatchedColor && (
                    <MapColorForm
                      key={`color-${row.id}-${row.product_id ?? 'none'}`}
                      row={row}
                      colors={colors}
                      productStockColors={productStockColors}
                      onAddColor={handleAddColor}
                      onSubmit={handleResolveColor}
                    />
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
