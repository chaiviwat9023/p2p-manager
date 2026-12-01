import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Edit3,
  Package,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  addColor,
  addPattern,
  createProduct,
  createStockSku,
  dbClient,
  listColors,
  listPatterns,
  listProducts,
  listStockSkus,
  setProductStatus,
  syncUnitCostSnapshotsForProduct,
  updateProduct,
  updateStockSku,
  type ProductRow,
  type ProductStatus,
  type StockSkuRow,
} from '../../db';
import {
  reResolveAllUnresolvedLines,
  removeStockSkuImage,
  uploadStockSkuImage,
} from '../../services';
import {
  Badge,
  Card,
  ConfirmDialog,
  EmptyState,
  Modal,
  PageHeader,
  SkuThumbnail,
  formatThb,
  getErrorMessage,
} from '../components';

export interface CatalogPageProps {
  onDataChanged?: () => void;
}

interface ProductFormState {
  product_code: string;
  pattern: string;
  name: string;
  unit_cost: string;
  sale_price: string;
  status: ProductStatus;
  note: string;
}

interface StockSkuFormState {
  color: string;
  low_stock_threshold: string;
  status: ProductStatus;
  note: string;
}

const EMPTY_PRODUCT_FORM: ProductFormState = {
  product_code: '',
  pattern: '(none)',
  name: '',
  unit_cost: '',
  sale_price: '',
  status: 'active',
  note: '',
};

const EMPTY_SKU_FORM: StockSkuFormState = {
  color: '',
  low_stock_threshold: '5',
  status: 'active',
  note: '',
};

function parseNullablePrice(raw: string, fieldLabel: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${fieldLabel}ต้องเป็นตัวเลขที่ไม่ติดลบ`);
  }
  return num;
}

function mapCatalogError(error: unknown): string {
  const message = getErrorMessage(error);
  if (/UNIQUE/i.test(message) && /products/i.test(message)) {
    return 'รหัสสินค้า (Product Code) และลาย (Pattern) นี้มีอยู่ในระบบแล้ว';
  }
  if (/UNIQUE/i.test(message) && /stock_skus/i.test(message)) {
    return 'สี (Color) นี้มีอยู่แล้วในสินค้านี้';
  }
  return message;
}

export function CatalogPage({ onDataChanged }: CatalogPageProps) {
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [stockSkus, setStockSkus] = useState<StockSkuRow[]>([]);
  const [patterns, setPatterns] = useState<string[]>(['(none)']);
  const [colors, setColors] = useState<string[]>([]);
  const [appDataDir, setAppDataDir] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'all'>('active');
  const [expandedProductIds, setExpandedProductIds] = useState<Set<number>>(
    () => new Set(),
  );

  // Product modal state
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductRow | null>(null);
  const [productForm, setProductForm] =
    useState<ProductFormState>(EMPTY_PRODUCT_FORM);
  const [productSaving, setProductSaving] = useState(false);
  const [productError, setProductError] = useState<string | null>(null);

  // Inline "+ เพิ่มลาย" inside Product modal
  const [addingPattern, setAddingPattern] = useState(false);
  const [newPatternName, setNewPatternName] = useState('');
  const [patternSaving, setPatternSaving] = useState(false);

  // Stock SKU modal state
  const [skuModalOpen, setSkuModalOpen] = useState(false);
  const [skuModalProduct, setSkuModalProduct] = useState<ProductRow | null>(
    null,
  );
  const [editingSku, setEditingSku] = useState<StockSkuRow | null>(null);
  const [skuForm, setSkuForm] = useState<StockSkuFormState>(EMPTY_SKU_FORM);
  const [skuPendingFile, setSkuPendingFile] = useState<File | null>(null);
  const [skuSaving, setSkuSaving] = useState(false);
  const [skuError, setSkuError] = useState<string | null>(null);

  // Inline "+ เพิ่มสี" inside Stock SKU modal
  const [addingColor, setAddingColor] = useState(false);
  const [newColorName, setNewColorName] = useState('');
  const [colorSaving, setColorSaving] = useState(false);

  // Row-level photo upload/removal tracking
  const [uploadingSkuId, setUploadingSkuId] = useState<number | null>(null);
  const [imageVersions, setImageVersions] = useState<Record<number, number>>(
    {},
  );
  const [confirmRemovePhotoSku, setConfirmRemovePhotoSku] =
    useState<StockSkuRow | null>(null);
  const [removingPhoto, setRemovingPhoto] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const fileInputRefs = useRef<Record<number, HTMLInputElement | null>>({});

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [prods, skus, patList, colList, dir] = await Promise.all([
        listProducts(true),
        listStockSkus(),
        listPatterns(),
        listColors(),
        dbClient.getAppDataDir().catch(() => null),
      ]);
      setProducts(prods);
      setStockSkus(skus);
      setPatterns(patList.length > 0 ? patList : ['(none)']);
      setColors(colList);
      setAppDataDir(dir);
    } catch (err) {
      setLoadError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const skusByProductId = useMemo(() => {
    const map = new Map<number, StockSkuRow[]>();
    for (const sku of stockSkus) {
      const list = map.get(sku.product_id);
      if (list) {
        list.push(sku);
      } else {
        map.set(sku.product_id, [sku]);
      }
    }
    return map;
  }, [stockSkus]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((product) => {
      if (statusFilter === 'active' && product.status !== 'active') {
        return false;
      }
      if (!q) return true;

      const skus = skusByProductId.get(product.id) ?? [];
      const skuMatch = skus.some(
        (s) =>
          s.color.toLowerCase().includes(q) || s.note.toLowerCase().includes(q),
      );
      return (
        product.product_code.toLowerCase().includes(q) ||
        product.pattern.toLowerCase().includes(q) ||
        product.name.toLowerCase().includes(q) ||
        product.note.toLowerCase().includes(q) ||
        skuMatch
      );
    });
  }, [products, skusByProductId, searchQuery, statusFilter]);

  function toggleExpand(productId: number) {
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

  function openCreateProductModal() {
    setEditingProduct(null);
    setProductForm({
      ...EMPTY_PRODUCT_FORM,
      pattern: patterns.includes('(none)') ? '(none)' : (patterns[0] ?? '(none)'),
    });
    setProductError(null);
    setAddingPattern(false);
    setNewPatternName('');
    setProductModalOpen(true);
  }

  function openEditProductModal(product: ProductRow) {
    setEditingProduct(product);
    setProductForm({
      product_code: product.product_code,
      pattern: product.pattern,
      name: product.name,
      unit_cost: product.unit_cost !== null ? String(product.unit_cost) : '',
      sale_price: product.sale_price !== null ? String(product.sale_price) : '',
      status: product.status,
      note: product.note,
    });
    setProductError(null);
    setAddingPattern(false);
    setNewPatternName('');
    setProductModalOpen(true);
  }

  async function handleQuickAddPattern() {
    const trimmed = newPatternName.trim();
    if (!trimmed) return;
    setPatternSaving(true);
    setProductError(null);
    try {
      const added = await addPattern(trimmed);
      const updatedPatterns = await listPatterns();
      setPatterns(updatedPatterns);
      setProductForm((prev) => ({ ...prev, pattern: added }));
      setNewPatternName('');
      setAddingPattern(false);
    } catch (err) {
      setProductError(getErrorMessage(err));
    } finally {
      setPatternSaving(false);
    }
  }

  async function handleSaveProduct(event: React.FormEvent) {
    event.preventDefault();
    setProductError(null);

    const code = productForm.product_code.trim();
    if (!code) {
      setProductError('กรุณาระบุรหัสสินค้า (Product Code)');
      return;
    }

    let unitCost: number | null;
    let salePrice: number | null;
    try {
      unitCost = parseNullablePrice(productForm.unit_cost, 'ต้นทุนต่อหน่วย');
      salePrice = parseNullablePrice(productForm.sale_price, 'ราคาขายอ้างอิง');
    } catch (err) {
      setProductError(getErrorMessage(err));
      return;
    }

    setProductSaving(true);
    try {
      let saved: ProductRow;
      if (editingProduct) {
        saved = await updateProduct(editingProduct.id, {
          product_code: code,
          pattern: productForm.pattern,
          name: productForm.name,
          unit_cost: unitCost,
          sale_price: salePrice,
          status: productForm.status,
          note: productForm.note,
        });
      } else {
        saved = await createProduct({
          product_code: code,
          pattern: productForm.pattern,
          name: productForm.name,
          unit_cost: unitCost,
          sale_price: salePrice,
          status: productForm.status,
          note: productForm.note,
        });
      }

      if (saved.unit_cost !== null) {
        await syncUnitCostSnapshotsForProduct(saved.id);
      }
      await reResolveAllUnresolvedLines();

      setProductModalOpen(false);
      setExpandedProductIds((prev) => new Set(prev).add(saved.id));
      setActionFeedback({
        type: 'success',
        text: editingProduct
          ? `อัปเดตสินค้า ${saved.product_code} (${saved.pattern}) เรียบร้อยแล้ว`
          : `เพิ่มสินค้า ${saved.product_code} (${saved.pattern}) เรียบร้อยแล้ว`,
      });
      await loadCatalog();
      onDataChanged?.();
    } catch (err) {
      setProductError(mapCatalogError(err));
    } finally {
      setProductSaving(false);
    }
  }

  async function handleToggleProductStatus(product: ProductRow) {
    const nextStatus: ProductStatus =
      product.status === 'active' ? 'inactive' : 'active';
    try {
      await setProductStatus(product.id, nextStatus);
      await loadCatalog();
      onDataChanged?.();
    } catch (err) {
      setActionFeedback({ type: 'error', text: getErrorMessage(err) });
    }
  }

  function openCreateSkuModal(product: ProductRow) {
    const existingColors = new Set(
      (skusByProductId.get(product.id) ?? []).map((s) => s.color),
    );
    const defaultColor =
      colors.find((c) => !existingColors.has(c)) ?? colors[0] ?? '';

    setSkuModalProduct(product);
    setEditingSku(null);
    setSkuForm({
      ...EMPTY_SKU_FORM,
      color: defaultColor,
    });
    setSkuPendingFile(null);
    setSkuError(null);
    setAddingColor(false);
    setNewColorName('');
    setSkuModalOpen(true);
  }

  function openEditSkuModal(product: ProductRow, sku: StockSkuRow) {
    setSkuModalProduct(product);
    setEditingSku(sku);
    setSkuForm({
      color: sku.color,
      low_stock_threshold: String(sku.low_stock_threshold),
      status: sku.status,
      note: sku.note,
    });
    setSkuPendingFile(null);
    setSkuError(null);
    setAddingColor(false);
    setNewColorName('');
    setSkuModalOpen(true);
  }

  async function handleQuickAddColor() {
    const trimmed = newColorName.trim();
    if (!trimmed) return;
    setColorSaving(true);
    setSkuError(null);
    try {
      const added = await addColor(trimmed);
      const updatedColors = await listColors();
      setColors(updatedColors);
      setSkuForm((prev) => ({ ...prev, color: added }));
      setNewColorName('');
      setAddingColor(false);
    } catch (err) {
      setSkuError(getErrorMessage(err));
    } finally {
      setColorSaving(false);
    }
  }

  async function handleSaveSku(event: React.FormEvent) {
    event.preventDefault();
    if (!skuModalProduct) return;
    setSkuError(null);

    const colorValue = skuForm.color.trim();
    if (!colorValue) {
      setSkuError('กรุณาเลือกสี (Color)');
      return;
    }

    const thresholdNum = Number(skuForm.low_stock_threshold.trim());
    if (!Number.isInteger(thresholdNum) || thresholdNum < 0) {
      setSkuError('จุดแจ้งเตือนสต็อกต่ำต้องเป็นจำนวนเต็มที่ไม่ติดลบ (0 ขึ้นไป)');
      return;
    }

    setSkuSaving(true);
    try {
      let savedSku: StockSkuRow;
      if (editingSku) {
        savedSku = await updateStockSku(editingSku.id, {
          color: colorValue,
          low_stock_threshold: thresholdNum,
          status: skuForm.status,
          note: skuForm.note,
        });
      } else {
        savedSku = await createStockSku({
          product_id: skuModalProduct.id,
          color: colorValue,
          low_stock_threshold: thresholdNum,
          status: skuForm.status,
          note: skuForm.note,
        });
      }

      if (skuPendingFile) {
        await uploadStockSkuImage(savedSku.id, skuPendingFile);
        setImageVersions((prev) => ({
          ...prev,
          [savedSku.id]: Date.now(),
        }));
      }

      await reResolveAllUnresolvedLines();

      setSkuModalOpen(false);
      setExpandedProductIds((prev) => new Set(prev).add(skuModalProduct.id));
      setActionFeedback({
        type: 'success',
        text: editingSku
          ? `อัปเดตสี ${savedSku.color} ของ ${skuModalProduct.product_code} (${skuModalProduct.pattern}) แล้ว`
          : `เพิ่มสี ${savedSku.color} ใน ${skuModalProduct.product_code} (${skuModalProduct.pattern}) แล้ว`,
      });
      await loadCatalog();
      onDataChanged?.();
    } catch (err) {
      setSkuError(mapCatalogError(err));
    } finally {
      setSkuSaving(false);
    }
  }

  async function handleUploadPhotoForSku(sku: StockSkuRow, file: File | null) {
    if (!file) return;
    setUploadingSkuId(sku.id);
    setActionFeedback(null);
    try {
      await uploadStockSkuImage(sku.id, file);
      setImageVersions((prev) => ({ ...prev, [sku.id]: Date.now() }));
      setActionFeedback({
        type: 'success',
        text: `บันทึกรูปภาพสี ${sku.color} เรียบร้อยแล้ว`,
      });
      await loadCatalog();
    } catch (err) {
      setActionFeedback({
        type: 'error',
        text: `อัปโหลดรูปภาพไม่สำเร็จ: ${getErrorMessage(err)}`,
      });
    } finally {
      setUploadingSkuId(null);
      const input = fileInputRefs.current[sku.id];
      if (input) input.value = '';
    }
  }

  async function handleConfirmRemovePhoto() {
    if (!confirmRemovePhotoSku || !confirmRemovePhotoSku.image_rel_path) return;
    setRemovingPhoto(true);
    try {
      await removeStockSkuImage(
        confirmRemovePhotoSku.id,
        confirmRemovePhotoSku.image_rel_path,
      );
      setImageVersions((prev) => ({
        ...prev,
        [confirmRemovePhotoSku.id]: Date.now(),
      }));
      setConfirmRemovePhotoSku(null);
      setActionFeedback({
        type: 'success',
        text: 'ลบรูปภาพเรียบร้อยแล้ว',
      });
      await loadCatalog();
    } catch (err) {
      setActionFeedback({
        type: 'error',
        text: `ลบรูปภาพไม่สำเร็จ: ${getErrorMessage(err)}`,
      });
    } finally {
      setRemovingPhoto(false);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="รายการสินค้าและรูปภาพ"
        subtitle="จัดการสินค้า (Product Code, Pattern) ต้นทุนต่อหน่วย ราคาขาย และสีสินค้า (Stock SKU) พร้อมรูปภาพ"
        actions={
          <button
            type="button"
            onClick={openCreateProductModal}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            เพิ่มสินค้าใหม่
          </button>
        }
      />

      {actionFeedback && (
        <div
          className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-sm ${
            actionFeedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{actionFeedback.text}</span>
          <button
            type="button"
            onClick={() => setActionFeedback(null)}
            className="text-xs underline opacity-80 hover:opacity-100"
          >
            ปิด
          </button>
        </div>
      )}

      {loadError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          ไม่สามารถโหลดข้อมูลสินค้าได้: {loadError}
        </div>
      )}

      <Card padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-64 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ค้นหา Product Code, ลาย, ชื่อสินค้า, สี หรือหมายเหตุ..."
              className="w-full rounded-lg border border-stone-300 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-stone-300 bg-stone-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setStatusFilter('active')}
                className={`rounded-md px-3 py-1.5 font-medium transition ${
                  statusFilter === 'active'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                ใช้งานอยู่ (Active)
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className={`rounded-md px-3 py-1.5 font-medium transition ${
                  statusFilter === 'all'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                ทั้งหมด ({products.length})
              </button>
            </div>
          </div>
        </div>
      </Card>

      {loading ? (
        <Card>
          <div className="py-12 text-center text-sm text-slate-500">
            กำลังโหลดรายการสินค้า...
          </div>
        </Card>
      ) : filteredProducts.length === 0 ? (
        <EmptyState
          icon={<Package className="h-5 w-5" />}
          title={
            products.length === 0
              ? 'ยังไม่มีสินค้าในระบบ'
              : 'ไม่พบสินค้าที่ตรงกับตัวกรอง'
          }
          description={
            products.length === 0
              ? 'เริ่มต้นเพิ่มสินค้า (Product Code + Pattern) เพื่อกำหนดต้นทุนและติดตามสต็อกรายสี'
              : 'ลองเปลี่ยนคำค้นหาหรือเลือกดูสินค้าทั้งหมด'
          }
          action={
            products.length === 0 ? (
              <button
                type="button"
                onClick={openCreateProductModal}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
              >
                <Plus className="h-4 w-4" />
                เพิ่มสินค้าแรก
              </button>
            ) : undefined
          }
        />
      ) : (
        <Card padding="none" className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50/80 text-xs font-medium text-slate-500">
                  <th className="w-10 px-3 py-3" />
                  <th className="px-4 py-3">รหัส / ลาย</th>
                  <th className="px-4 py-3">ชื่อสินค้า</th>
                  <th className="px-4 py-3 text-right">ต้นทุน (Unit Cost)</th>
                  <th className="px-4 py-3 text-right">ราคาขายอ้างอิง</th>
                  <th className="px-4 py-3 text-center">สี (Stock SKU)</th>
                  <th className="px-4 py-3">สถานะ</th>
                  <th className="px-4 py-3">หมายเหตุ</th>
                  <th className="px-4 py-3 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200">
                {filteredProducts.map((product) => {
                  const skus = skusByProductId.get(product.id) ?? [];
                  const isExpanded = expandedProductIds.has(product.id);

                  return (
                    <ProductGroupRows
                      key={product.id}
                      product={product}
                      skus={skus}
                      isExpanded={isExpanded}
                      appDataDir={appDataDir}
                      uploadingSkuId={uploadingSkuId}
                      imageVersions={imageVersions}
                      fileInputRefs={fileInputRefs}
                      onToggleExpand={() => toggleExpand(product.id)}
                      onEditProduct={() => openEditProductModal(product)}
                      onToggleStatus={() => void handleToggleProductStatus(product)}
                      onAddSku={() => openCreateSkuModal(product)}
                      onEditSku={(sku) => openEditSkuModal(product, sku)}
                      onUploadPhoto={(sku, file) =>
                        void handleUploadPhotoForSku(sku, file)
                      }
                      onRequestRemovePhoto={(sku) =>
                        setConfirmRemovePhotoSku(sku)
                      }
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Create / Edit Product Modal */}
      <Modal
        open={productModalOpen}
        onClose={() => !productSaving && setProductModalOpen(false)}
        title={editingProduct ? 'แก้ไขข้อมูลสินค้า' : 'เพิ่มสินค้าใหม่ (Product)'}
        subtitle="ต้นทุน (Unit Cost) และราคาขายอ้างอิงใช้ร่วมกันทุกสีภายใต้รหัสสินค้าและลายเดียวกัน"
        closeDisabled={productSaving}
      >
        <form onSubmit={(e) => void handleSaveProduct(e)} className="space-y-4">
          {productError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {productError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                รหัสสินค้า (Product Code) <span className="text-rose-600">*</span>
              </label>
              <input
                type="text"
                value={productForm.product_code}
                onChange={(e) =>
                  setProductForm((prev) => ({
                    ...prev,
                    product_code: e.target.value,
                  }))
                }
                placeholder="เช่น 3941"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
                required
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700">
                  ลายผ้า (Pattern)
                </label>
                <button
                  type="button"
                  onClick={() => setAddingPattern((v) => !v)}
                  className="text-xs font-medium text-sky-700 hover:underline"
                >
                  {addingPattern ? 'ยกเลิก' : '+ เพิ่มลาย'}
                </button>
              </div>
              <select
                value={productForm.pattern}
                onChange={(e) =>
                  setProductForm((prev) => ({ ...prev, pattern: e.target.value }))
                }
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
              >
                {patterns.map((pat) => (
                  <option key={pat} value={pat}>
                    {pat === '(none)' ? '(none) — ไม่มีลาย' : pat}
                  </option>
                ))}
              </select>

              {addingPattern && (
                <div className="mt-2 flex gap-2">
                  <input
                    type="text"
                    value={newPatternName}
                    onChange={(e) => setNewPatternName(e.target.value)}
                    placeholder="ชื่อลายใหม่ เช่น ลายไทย"
                    className="flex-1 rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs focus:border-slate-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleQuickAddPattern()}
                    disabled={patternSaving || !newPatternName.trim()}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {patternSaving ? '...' : 'เพิ่ม'}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              ชื่อสินค้า
            </label>
            <input
              type="text"
              value={productForm.name}
              onChange={(e) =>
                setProductForm((prev) => ({ ...prev, name: e.target.value }))
              }
              placeholder="เช่น กางเกงช้าง ขายาว"
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                ต้นทุนต่อหน่วย (บาท)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={productForm.unit_cost}
                onChange={(e) =>
                  setProductForm((prev) => ({
                    ...prev,
                    unit_cost: e.target.value,
                  }))
                }
                placeholder="เว้นว่างได้"
                className="tabular-nums w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                ราคาขายอ้างอิง (บาท)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={productForm.sale_price}
                onChange={(e) =>
                  setProductForm((prev) => ({
                    ...prev,
                    sale_price: e.target.value,
                  }))
                }
                placeholder="เว้นว่างได้"
                className="tabular-nums w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                สถานะ
              </label>
              <select
                value={productForm.status}
                onChange={(e) =>
                  setProductForm((prev) => ({
                    ...prev,
                    status: e.target.value as ProductStatus,
                  }))
                }
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
              >
                <option value="active">ใช้งาน (Active)</option>
                <option value="inactive">ปิดใช้งาน (Inactive)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              หมายเหตุ
            </label>
            <textarea
              rows={2}
              value={productForm.note}
              onChange={(e) =>
                setProductForm((prev) => ({ ...prev, note: e.target.value }))
              }
              placeholder="บันทึกเพิ่มเติมเกี่ยวกับเนื้อผ้าหรือรุ่น..."
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2.5 border-t border-stone-200 pt-4">
            <button
              type="button"
              onClick={() => setProductModalOpen(false)}
              disabled={productSaving}
              className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-stone-100 disabled:opacity-50"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={productSaving}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {productSaving ? 'กำลังบันทึก...' : 'บันทึกข้อมูลสินค้า'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Create / Edit Stock SKU Modal */}
      <Modal
        open={skuModalOpen}
        onClose={() => !skuSaving && setSkuModalOpen(false)}
        title={
          editingSku
            ? `แก้ไขสีสินค้า (${editingSku.color})`
            : 'เพิ่มสีสินค้า (Stock SKU)'
        }
        subtitle={
          skuModalProduct
            ? `สินค้า: ${skuModalProduct.product_code} (${skuModalProduct.pattern})${
                skuModalProduct.name ? ` — ${skuModalProduct.name}` : ''
              }`
            : undefined
        }
        closeDisabled={skuSaving}
      >
        <form onSubmit={(e) => void handleSaveSku(e)} className="space-y-4">
          {skuError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {skuError}
            </div>
          )}

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-700">
                สี (Color) <span className="text-rose-600">*</span>
              </label>
              <button
                type="button"
                onClick={() => setAddingColor((v) => !v)}
                className="text-xs font-medium text-sky-700 hover:underline"
              >
                {addingColor ? 'ยกเลิก' : '+ เพิ่มสี'}
              </button>
            </div>
            <select
              value={skuForm.color}
              onChange={(e) =>
                setSkuForm((prev) => ({ ...prev, color: e.target.value }))
              }
              className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
              required
            >
              <option value="" disabled>
                -- เลือกสี --
              </option>
              {colors.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            {addingColor && (
              <div className="mt-2 flex gap-2">
                <input
                  type="text"
                  value={newColorName}
                  onChange={(e) => setNewColorName(e.target.value)}
                  placeholder="ชื่อสีใหม่ เช่น ม่วง"
                  className="flex-1 rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs focus:border-slate-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleQuickAddColor()}
                  disabled={colorSaving || !newColorName.trim()}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {colorSaving ? '...' : 'เพิ่ม'}
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                จุดแจ้งเตือนสต็อกต่ำ (ชิ้น)
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={skuForm.low_stock_threshold}
                onChange={(e) =>
                  setSkuForm((prev) => ({
                    ...prev,
                    low_stock_threshold: e.target.value,
                  }))
                }
                className="tabular-nums w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                สถานะ
              </label>
              <select
                value={skuForm.status}
                onChange={(e) =>
                  setSkuForm((prev) => ({
                    ...prev,
                    status: e.target.value as ProductStatus,
                  }))
                }
                className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
              >
                <option value="active">ใช้งาน (Active)</option>
                <option value="inactive">ปิดใช้งาน (Inactive)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              รูปภาพสินค้า (ย่อขนาดและแปลงเป็น WebP อัตโนมัติ)
            </label>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => setSkuPendingFile(e.target.files?.[0] ?? null)}
              className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border file:border-stone-300 file:bg-stone-50 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-700 hover:file:bg-stone-100"
            />
            {skuPendingFile && (
              <p className="mt-1 text-xs text-emerald-700">
                เลือกไฟล์: {skuPendingFile.name}
              </p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              หมายเหตุสีสินค้า
            </label>
            <textarea
              rows={2}
              value={skuForm.note}
              onChange={(e) =>
                setSkuForm((prev) => ({ ...prev, note: e.target.value }))
              }
              placeholder="หมายเหตุเพิ่มเติม..."
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2.5 border-t border-stone-200 pt-4">
            <button
              type="button"
              onClick={() => setSkuModalOpen(false)}
              disabled={skuSaving}
              className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-stone-100 disabled:opacity-50"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={skuSaving}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {skuSaving ? 'กำลังบันทึก...' : 'บันทึกสีสินค้า'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmRemovePhotoSku !== null}
        title="ยืนยันการลบรูปภาพ"
        message={
          confirmRemovePhotoSku
            ? `ต้องการลบรูปภาพของสี "${confirmRemovePhotoSku.color}" ออกจากเครื่องใช่หรือไม่?`
            : ''
        }
        confirmLabel="ลบรูปภาพ"
        variant="danger"
        loading={removingPhoto}
        onConfirm={() => void handleConfirmRemovePhoto()}
        onCancel={() => setConfirmRemovePhotoSku(null)}
      />
    </div>
  );
}

interface ProductGroupRowsProps {
  product: ProductRow;
  skus: StockSkuRow[];
  isExpanded: boolean;
  appDataDir: string | null;
  uploadingSkuId: number | null;
  imageVersions: Record<number, number>;
  fileInputRefs: React.MutableRefObject<Record<number, HTMLInputElement | null>>;
  onToggleExpand: () => void;
  onEditProduct: () => void;
  onToggleStatus: () => void;
  onAddSku: () => void;
  onEditSku: (sku: StockSkuRow) => void;
  onUploadPhoto: (sku: StockSkuRow, file: File | null) => void;
  onRequestRemovePhoto: (sku: StockSkuRow) => void;
}

function ProductGroupRows({
  product,
  skus,
  isExpanded,
  appDataDir,
  uploadingSkuId,
  imageVersions,
  fileInputRefs,
  onToggleExpand,
  onEditProduct,
  onToggleStatus,
  onAddSku,
  onEditSku,
  onUploadPhoto,
  onRequestRemovePhoto,
}: ProductGroupRowsProps) {
  return (
    <>
      <tr
        className={`transition hover:bg-stone-50/80 ${
          product.status === 'inactive' ? 'bg-stone-50/50 opacity-75' : ''
        }`}
      >
        <td className="px-3 py-3 text-center">
          <button
            type="button"
            onClick={onToggleExpand}
            aria-label={isExpanded ? 'ซ่อนรายการสี' : 'แสดงรายการสี'}
            className="rounded-md p-1 text-slate-500 transition hover:bg-stone-200/70 hover:text-slate-900"
          >
            {isExpanded ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </button>
        </td>
        <td className="px-4 py-3">
          <button
            type="button"
            onClick={onToggleExpand}
            className="flex items-center gap-2 text-left"
          >
            <span className="tabular-nums font-semibold text-slate-900">
              {product.product_code}
            </span>
            <Badge variant={product.pattern === '(none)' ? 'neutral' : 'info'}>
              {product.pattern}
            </Badge>
          </button>
        </td>
        <td className="px-4 py-3 text-slate-800">
          {product.name || <span className="text-slate-400">—</span>}
        </td>
        <td className="tabular-nums px-4 py-3 text-right font-medium text-slate-900">
          {product.unit_cost !== null ? (
            formatThb(product.unit_cost)
          ) : (
            <Badge variant="warning">ยังไม่ระบุ</Badge>
          )}
        </td>
        <td className="tabular-nums px-4 py-3 text-right text-slate-700">
          {formatThb(product.sale_price)}
        </td>
        <td className="px-4 py-3 text-center">
          <button
            type="button"
            onClick={onToggleExpand}
            className="tabular-nums inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-xs font-medium text-slate-700 hover:bg-stone-100"
          >
            {skus.length} สี
          </button>
        </td>
        <td className="px-4 py-3">
          <Badge variant={product.status === 'active' ? 'success' : 'neutral'}>
            {product.status === 'active' ? 'ใช้งาน' : 'ปิดใช้งาน'}
          </Badge>
        </td>
        <td className="max-w-48 truncate px-4 py-3 text-xs text-slate-500">
          {product.note || '—'}
        </td>
        <td className="px-4 py-3 text-right">
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={onAddSku}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-stone-100"
            >
              + เพิ่มสี
            </button>
            <button
              type="button"
              onClick={onEditProduct}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-stone-100"
            >
              แก้ไข
            </button>
            <button
              type="button"
              onClick={onToggleStatus}
              className="rounded-lg px-2 py-1 text-xs text-slate-500 transition hover:bg-stone-100 hover:text-slate-800"
            >
              {product.status === 'active' ? 'ปิด' : 'เปิด'}
            </button>
          </div>
        </td>
      </tr>

      {isExpanded && (
        <tr className="bg-stone-50/75">
          <td colSpan={9} className="px-6 py-4">
            <div className="rounded-xl border border-stone-200 bg-white p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-700">
                  รายการสีและรูปภาพ (Stock SKU) — {product.product_code} (
                  {product.pattern})
                </div>
                <button
                  type="button"
                  onClick={onAddSku}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  เพิ่มสีใหม่
                </button>
              </div>

              {skus.length === 0 ? (
                <div className="rounded-lg border border-dashed border-stone-300 bg-stone-50 px-4 py-6 text-center text-xs text-slate-500">
                  ยังไม่มีสี (Stock SKU) สำหรับสินค้านี้ — กด &quot;+ เพิ่มสีใหม่&quot;
                  เพื่อเริ่มติดตามสต็อกและแนบรูปภาพรายสี
                </div>
              ) : (
                <div className="divide-y divide-stone-200">
                  {skus.map((sku) => {
                    const isUploading = uploadingSkuId === sku.id;

                    return (
                      <div
                        key={sku.id}
                        className="flex flex-wrap items-center justify-between gap-4 py-3 first:pt-1 last:pb-1"
                      >
                        <div className="flex items-center gap-3.5">
                          <SkuThumbnail
                            imageRelPath={sku.image_rel_path}
                            appDataDir={appDataDir}
                            alt={`${product.product_code} ${product.pattern} ${sku.color}`}
                            size="lg"
                            cacheKey={imageVersions[sku.id]}
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-900">
                                สี{sku.color}
                              </span>
                              <Badge
                                variant={
                                  sku.status === 'active' ? 'success' : 'neutral'
                                }
                              >
                                {sku.status === 'active' ? 'ใช้งาน' : 'ปิดใช้งาน'}
                              </Badge>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                              <span className="tabular-nums">
                                แจ้งเตือนต่ำกว่า: ≤ {sku.low_stock_threshold} ชิ้น
                              </span>
                              {sku.note && <span>หมายเหตุ: {sku.note}</span>}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            ref={(el) => {
                              fileInputRefs.current[sku.id] = el;
                            }}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) =>
                              onUploadPhoto(sku, e.target.files?.[0] ?? null)
                            }
                          />

                          <button
                            type="button"
                            disabled={isUploading}
                            onClick={() => fileInputRefs.current[sku.id]?.click()}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-stone-100 disabled:opacity-50"
                          >
                            <Upload className="h-3.5 w-3.5" />
                            {isUploading
                              ? 'กำลังอัปโหลด...'
                              : sku.image_rel_path
                                ? 'เปลี่ยนรูป'
                                : 'อัปโหลดรูป'}
                          </button>

                          {sku.image_rel_path && (
                            <button
                              type="button"
                              onClick={() => onRequestRemovePhoto(sku)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              ลบรูป
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => onEditSku(sku)}
                            className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-stone-100"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            แก้ไข
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
