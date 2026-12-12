import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Edit3,
  Info,
  Layers,
  Lock,
  Package,
  Palette,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
} from 'lucide-react';
import { formatStandardSku } from '../../core/normalization';
import type { ProductStatus } from '../../core/types';
import {
  createColor,
  createPattern,
  createProduct,
  createProductWithSkus,
  createStockSku,
  deleteColor,
  deletePattern,
  isApiClientError,
  isVersionConflictError,
  listColors,
  listPatterns,
  listProducts,
  listStockSkus,
  updateProduct,
  updateStockSku,
  type ProductRow,
  type StockSkuRow,
} from '../../api/client';
import {
  reResolveAllUnresolvedLines,
  removeStockSkuImage,
  uploadStockSkuImage,
} from '../../services';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import {
  Badge,
  Card,
  ConfirmDialog,
  EmptyState,
  Modal,
  PageHeader,
  SegmentedControl,
  SkuCodePill,
  SkuThumbnail,
  formatThb,
  getErrorMessage,
} from '../components';

export interface CatalogPageProps {
  onDataChanged?: () => void;
}

type CatalogSubTab = 'products' | 'attributes';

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
  is_custom_sku: boolean;
  sku_code: string;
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
  is_custom_sku: false,
  sku_code: '',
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isProductRow(value: unknown): value is ProductRow {
  return (
    isRecord(value) &&
    typeof value.id === 'number' &&
    typeof value.product_code === 'string' &&
    typeof value.pattern === 'string' &&
    typeof value.version === 'number'
  );
}

function isStockSkuRow(value: unknown): value is StockSkuRow {
  return (
    isRecord(value) &&
    typeof value.id === 'number' &&
    typeof value.product_id === 'number' &&
    typeof value.color === 'string' &&
    typeof value.sku_code === 'string' &&
    typeof value.version === 'number'
  );
}

interface ConflictBannerState<T> {
  updatedByName: string | null;
  latest: T | null;
}

function mapCatalogError(error: unknown): string {
  if (isApiClientError(error)) {
    if (error.code === 'DUPLICATE_SKU') {
      return 'รหัส SKU ซ้ำกับรายการที่มีอยู่แล้วในระบบ (ยกเลิกการสร้างทั้งหมดแล้ว) กรุณาตรวจสอบรหัสสินค้า ลายผ้า หรือสีที่เลือก';
    }
    if (error.code === 'IN_USE') {
      return 'ไม่สามารถลบได้ เนื่องจากรายการนี้กำลังถูกใช้งานอยู่ในสินค้าหรือข้อมูลอื่น';
    }
  }
  const message = getErrorMessage(error);
  if (/UNIQUE/i.test(message) && /products/i.test(message)) {
    return 'รหัสสินค้า (Product Code) และลายผ้า (Pattern) นี้มีอยู่ในระบบแล้ว';
  }
  if (/UNIQUE/i.test(message) && /sku_code_norm/i.test(message)) {
    return 'รหัส SKU นี้ซ้ำกับรายการที่มีอยู่แล้วในระบบ กรุณาเปลี่ยนรหัส SKU หรือรหัสสินค้า/ลายผ้า';
  }
  if (/UNIQUE/i.test(message) && /stock_skus/i.test(message)) {
    return 'สี (Color) นี้มีอยู่แล้วในสินค้านี้';
  }
  return message;
}

export function CatalogPage({ onDataChanged }: CatalogPageProps) {
  const [activeTab, setActiveTab] = useState<CatalogSubTab>('products');

  const [products, setProducts] = useState<ProductRow[]>([]);
  const [stockSkus, setStockSkus] = useState<StockSkuRow[]>([]);
  const [patterns, setPatterns] = useState<string[]>(['(none)']);
  const [colors, setColors] = useState<string[]>([]);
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
  const [productConflict, setProductConflict] =
    useState<ConflictBannerState<ProductRow> | null>(null);

  // Quick Multi-Color Add state (Create Product modal)
  const [selectedColors, setSelectedColors] = useState<string[]>([]);
  const [multiColorThreshold, setMultiColorThreshold] = useState<string>('5');
  const [addingMultiColor, setAddingMultiColor] = useState(false);
  const [newMultiColorName, setNewMultiColorName] = useState('');
  const [multiColorSaving, setMultiColorSaving] = useState(false);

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
  const [skuConflict, setSkuConflict] =
    useState<ConflictBannerState<StockSkuRow> | null>(null);

  // Page-level conflict banner (photo upload/delete or status toggle)
  const [pageConflict, setPageConflict] = useState<{
    updatedByName: string | null;
  } | null>(null);

  // Inline "+ เพิ่มสี" inside Stock SKU modal
  const [addingColor, setAddingColor] = useState(false);
  const [newColorName, setNewColorName] = useState('');
  const [colorSaving, setColorSaving] = useState(false);

  // Attributes tab state (Patterns & Colors management)
  const [attrNewPattern, setAttrNewPattern] = useState('');
  const [attrPatternSaving, setAttrPatternSaving] = useState(false);
  const [attrNewColor, setAttrNewColor] = useState('');
  const [attrColorSaving, setAttrColorSaving] = useState(false);
  const [confirmDeleteAttr, setConfirmDeleteAttr] = useState<{
    kind: 'pattern' | 'color';
    name: string;
  } | null>(null);
  const [deletingAttr, setDeletingAttr] = useState(false);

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

  const loadCatalog = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!options.silent) {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const [prods, skus, patList, colList] = await Promise.all([
          listProducts(true),
          listStockSkus(),
          listPatterns(),
          listColors(),
        ]);
        setProducts(prods);
        setStockSkus(skus);
        setPatterns(patList.length > 0 ? patList : ['(none)']);
        setColors(colList);
        return { prods, skus };
      } catch (err) {
        setLoadError(getErrorMessage(err));
        return null;
      } finally {
        if (!options.silent) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const isAnyModalOpen =
    productModalOpen ||
    skuModalOpen ||
    confirmRemovePhotoSku !== null ||
    confirmDeleteAttr !== null;

  useLiveRefresh({
    onRefresh: async () => {
      await loadCatalog({ silent: true });
    },
    isPaused: isAnyModalOpen,
  });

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

  const patternUsageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const product of products) {
      counts.set(product.pattern, (counts.get(product.pattern) ?? 0) + 1);
    }
    return counts;
  }, [products]);

  const colorUsageCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const sku of stockSkus) {
      counts.set(sku.color, (counts.get(sku.color) ?? 0) + 1);
    }
    return counts;
  }, [stockSkus]);

  const activeProductCount = useMemo(
    () => products.filter((p) => p.status === 'active').length,
    [products],
  );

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
          s.sku_code.toLowerCase().includes(q) ||
          s.color.toLowerCase().includes(q) ||
          s.note.toLowerCase().includes(q),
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

  const liveAutoSkuPreview = useMemo(() => {
    if (!skuModalProduct || !skuForm.color.trim()) return '';
    return formatStandardSku(
      skuModalProduct.product_code,
      skuModalProduct.pattern,
      skuForm.color,
    );
  }, [skuModalProduct, skuForm.color]);

  const editingProductAutoSkuCount = useMemo(() => {
    if (!editingProduct) return 0;
    return (skusByProductId.get(editingProduct.id) ?? []).filter(
      (s) => s.is_custom_sku === 0,
    ).length;
  }, [editingProduct, skusByProductId]);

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
    setProductConflict(null);
    setSelectedColors([]);
    setMultiColorThreshold('5');
    setAddingMultiColor(false);
    setNewMultiColorName('');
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
    setProductConflict(null);
    setSelectedColors([]);
    setAddingPattern(false);
    setNewPatternName('');
    setProductModalOpen(true);
  }

  function toggleMultiColor(color: string) {
    setSelectedColors((prev) =>
      prev.includes(color) ? prev.filter((c) => c !== color) : [...prev, color],
    );
  }

  async function handleQuickAddMultiColor() {
    const trimmed = newMultiColorName.trim();
    if (!trimmed) return;
    setMultiColorSaving(true);
    setProductError(null);
    try {
      const added = await createColor(trimmed);
      const updatedColors = await listColors();
      setColors(updatedColors);
      setSelectedColors((prev) =>
        prev.includes(added) ? prev : [...prev, added],
      );
      setNewMultiColorName('');
      setAddingMultiColor(false);
    } catch (err) {
      setProductError(getErrorMessage(err));
    } finally {
      setMultiColorSaving(false);
    }
  }

  async function handleReloadLatestProduct() {
    if (!editingProduct) return;
    const latestFromConflict = productConflict?.latest ?? null;
    const refreshed = await loadCatalog({ silent: true });
    const latest =
      refreshed?.prods.find((p) => p.id === editingProduct.id) ??
      latestFromConflict;
    if (latest) {
      setEditingProduct(latest);
      setProductForm({
        product_code: latest.product_code,
        pattern: latest.pattern,
        name: latest.name,
        unit_cost: latest.unit_cost !== null ? String(latest.unit_cost) : '',
        sale_price: latest.sale_price !== null ? String(latest.sale_price) : '',
        status: latest.status,
        note: latest.note,
      });
    }
    setProductConflict(null);
    setProductError(null);
  }

  async function handleQuickAddPattern() {
    const trimmed = newPatternName.trim();
    if (!trimmed) return;
    setPatternSaving(true);
    setProductError(null);
    try {
      const added = await createPattern(trimmed);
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
    setProductConflict(null);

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

    let thresholdNum = 5;
    if (!editingProduct && selectedColors.length > 0) {
      thresholdNum = Number(multiColorThreshold.trim());
      if (!Number.isInteger(thresholdNum) || thresholdNum < 0) {
        setProductError(
          'จุดแจ้งเตือนสต็อกต่ำต้องเป็นจำนวนเต็มที่ไม่ติดลบ (0 ขึ้นไป)',
        );
        return;
      }
    }

    setProductSaving(true);
    try {
      let saved: ProductRow;
      let createdSkuCount = 0;

      if (editingProduct) {
        saved = await updateProduct(editingProduct.id, {
          version: editingProduct.version,
          product_code: code,
          pattern: productForm.pattern,
          name: productForm.name,
          unit_cost: unitCost,
          sale_price: salePrice,
          status: productForm.status,
          note: productForm.note,
        });
      } else if (selectedColors.length > 0) {
        const result = await createProductWithSkus({
          product: {
            product_code: code,
            pattern: productForm.pattern,
            name: productForm.name,
            unit_cost: unitCost,
            sale_price: salePrice,
            status: productForm.status,
            note: productForm.note,
          },
          colors: selectedColors,
          low_stock_threshold: thresholdNum,
        });
        saved = result.product;
        createdSkuCount = result.skus.length;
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

      await reResolveAllUnresolvedLines();

      setProductModalOpen(false);
      setExpandedProductIds((prev) => new Set(prev).add(saved.id));
      setActionFeedback({
        type: 'success',
        text: editingProduct
          ? `อัปเดตสินค้า ${saved.product_code} (${saved.pattern}) เรียบร้อยแล้ว`
          : createdSkuCount > 0
            ? `เพิ่มสินค้า ${saved.product_code} (${saved.pattern}) พร้อม ${createdSkuCount} สี (Stock SKU) เรียบร้อยแล้ว`
            : `เพิ่มสินค้า ${saved.product_code} (${saved.pattern}) เรียบร้อยแล้ว`,
      });
      await loadCatalog();
      onDataChanged?.();
    } catch (err) {
      if (isVersionConflictError(err)) {
        setProductConflict({
          updatedByName: err.updatedByName,
          latest: isProductRow(err.latest) ? err.latest : null,
        });
      } else {
        setProductError(mapCatalogError(err));
      }
    } finally {
      setProductSaving(false);
    }
  }

  async function handleToggleProductStatus(product: ProductRow) {
    const nextStatus: ProductStatus =
      product.status === 'active' ? 'inactive' : 'active';
    setPageConflict(null);
    try {
      await updateProduct(product.id, {
        status: nextStatus,
        version: product.version,
      });
      await loadCatalog();
      onDataChanged?.();
    } catch (err) {
      if (isVersionConflictError(err)) {
        setPageConflict({ updatedByName: err.updatedByName });
      } else {
        setActionFeedback({ type: 'error', text: getErrorMessage(err) });
      }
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
      is_custom_sku: false,
      sku_code: '',
    });
    setSkuPendingFile(null);
    setSkuError(null);
    setSkuConflict(null);
    setAddingColor(false);
    setNewColorName('');
    setSkuModalOpen(true);
  }

  function openEditSkuModal(product: ProductRow, sku: StockSkuRow) {
    setSkuModalProduct(product);
    setEditingSku(sku);
    setSkuForm({
      color: sku.color,
      is_custom_sku: Boolean(sku.is_custom_sku),
      sku_code: sku.sku_code,
      low_stock_threshold: String(sku.low_stock_threshold),
      status: sku.status,
      note: sku.note,
    });
    setSkuPendingFile(null);
    setSkuError(null);
    setSkuConflict(null);
    setAddingColor(false);
    setNewColorName('');
    setSkuModalOpen(true);
  }

  async function handleReloadLatestSku() {
    if (!editingSku) return;
    const latestFromConflict = skuConflict?.latest ?? null;
    const refreshed = await loadCatalog({ silent: true });
    const latest =
      refreshed?.skus.find((s) => s.id === editingSku.id) ?? latestFromConflict;
    if (latest) {
      setEditingSku(latest);
      setSkuForm({
        color: latest.color,
        is_custom_sku: Boolean(latest.is_custom_sku),
        sku_code: latest.sku_code,
        low_stock_threshold: String(latest.low_stock_threshold),
        status: latest.status,
        note: latest.note,
      });
    }
    setSkuConflict(null);
    setSkuError(null);
  }

  function handleToggleCustomSku(nextCustom: boolean) {
    setSkuForm((prev) => {
      if (nextCustom) {
        const fallbackCode =
          prev.sku_code.trim() ||
          (skuModalProduct && prev.color.trim()
            ? formatStandardSku(
                skuModalProduct.product_code,
                skuModalProduct.pattern,
                prev.color,
              )
            : '');
        return {
          ...prev,
          is_custom_sku: true,
          sku_code: fallbackCode,
        };
      }
      return {
        ...prev,
        is_custom_sku: false,
      };
    });
  }

  async function handleQuickAddColor() {
    const trimmed = newColorName.trim();
    if (!trimmed) return;
    setColorSaving(true);
    setSkuError(null);
    try {
      const added = await createColor(trimmed);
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
    setSkuConflict(null);

    const colorValue = skuForm.color.trim();
    if (!colorValue) {
      setSkuError('กรุณาเลือกสี (Color)');
      return;
    }

    if (skuForm.is_custom_sku && !skuForm.sku_code.trim()) {
      setSkuError('กรุณาระบุรหัส SKU แบบกำหนดเอง หรือปิดโหมดกำหนดเองเพื่อใช้รหัสมาตรฐาน');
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
          version: editingSku.version,
          color: colorValue,
          is_custom_sku: skuForm.is_custom_sku,
          sku_code: skuForm.is_custom_sku ? skuForm.sku_code.trim() : undefined,
          low_stock_threshold: thresholdNum,
          status: skuForm.status,
          note: skuForm.note,
        });
      } else {
        savedSku = await createStockSku({
          product_id: skuModalProduct.id,
          color: colorValue,
          is_custom_sku: skuForm.is_custom_sku,
          sku_code: skuForm.is_custom_sku ? skuForm.sku_code.trim() : undefined,
          low_stock_threshold: thresholdNum,
          status: skuForm.status,
          note: skuForm.note,
        });
      }

      if (skuPendingFile) {
        await uploadStockSkuImage(savedSku.id, skuPendingFile, savedSku.version);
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
          ? `อัปเดตสี ${savedSku.color} (${savedSku.sku_code}) เรียบร้อยแล้ว`
          : `เพิ่มสี ${savedSku.color} (${savedSku.sku_code}) เรียบร้อยแล้ว`,
      });
      await loadCatalog();
      onDataChanged?.();
    } catch (err) {
      if (isVersionConflictError(err)) {
        setSkuConflict({
          updatedByName: err.updatedByName,
          latest: isStockSkuRow(err.latest) ? err.latest : null,
        });
      } else {
        setSkuError(mapCatalogError(err));
      }
    } finally {
      setSkuSaving(false);
    }
  }

  async function handleUploadPhotoForSku(sku: StockSkuRow, file: File | null) {
    if (!file) return;
    setUploadingSkuId(sku.id);
    setActionFeedback(null);
    setPageConflict(null);
    try {
      await uploadStockSkuImage(sku.id, file, sku.version);
      setImageVersions((prev) => ({ ...prev, [sku.id]: Date.now() }));
      setActionFeedback({
        type: 'success',
        text: `บันทึกรูปภาพสี ${sku.color} (${sku.sku_code}) เรียบร้อยแล้ว`,
      });
      await loadCatalog();
    } catch (err) {
      if (isVersionConflictError(err)) {
        setPageConflict({ updatedByName: err.updatedByName });
      } else {
        setActionFeedback({
          type: 'error',
          text: `อัปโหลดรูปภาพไม่สำเร็จ: ${getErrorMessage(err)}`,
        });
      }
    } finally {
      setUploadingSkuId(null);
      const input = fileInputRefs.current[sku.id];
      if (input) input.value = '';
    }
  }

  async function handleConfirmRemovePhoto() {
    if (!confirmRemovePhotoSku || !confirmRemovePhotoSku.image_rel_path) return;
    setRemovingPhoto(true);
    setPageConflict(null);
    try {
      await removeStockSkuImage(
        confirmRemovePhotoSku.id,
        confirmRemovePhotoSku.version,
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
      setConfirmRemovePhotoSku(null);
      if (isVersionConflictError(err)) {
        setPageConflict({ updatedByName: err.updatedByName });
      } else {
        setActionFeedback({
          type: 'error',
          text: `ลบรูปภาพไม่สำเร็จ: ${getErrorMessage(err)}`,
        });
      }
    } finally {
      setRemovingPhoto(false);
    }
  }

  async function handleAddAttributePattern(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = attrNewPattern.trim();
    if (!trimmed) return;
    setAttrPatternSaving(true);
    setActionFeedback(null);
    try {
      const added = await createPattern(trimmed);
      setAttrNewPattern('');
      setActionFeedback({
        type: 'success',
        text: `เพิ่มลายผ้า "${added}" เรียบร้อยแล้ว`,
      });
      await loadCatalog();
    } catch (err) {
      setActionFeedback({
        type: 'error',
        text: getErrorMessage(err),
      });
    } finally {
      setAttrPatternSaving(false);
    }
  }

  async function handleAddAttributeColor(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = attrNewColor.trim();
    if (!trimmed) return;
    setAttrColorSaving(true);
    setActionFeedback(null);
    try {
      const added = await createColor(trimmed);
      setAttrNewColor('');
      setActionFeedback({
        type: 'success',
        text: `เพิ่มสีมาตรฐาน "${added}" เรียบร้อยแล้ว`,
      });
      await loadCatalog();
    } catch (err) {
      setActionFeedback({
        type: 'error',
        text: getErrorMessage(err),
      });
    } finally {
      setAttrColorSaving(false);
    }
  }

  async function handleConfirmDeleteAttribute() {
    if (!confirmDeleteAttr) return;
    setDeletingAttr(true);
    setActionFeedback(null);
    try {
      if (confirmDeleteAttr.kind === 'pattern') {
        await deletePattern(confirmDeleteAttr.name);
        setActionFeedback({
          type: 'success',
          text: `ลบลายผ้า "${confirmDeleteAttr.name}" เรียบร้อยแล้ว`,
        });
      } else {
        await deleteColor(confirmDeleteAttr.name);
        setActionFeedback({
          type: 'success',
          text: `ลบสีมาตรฐาน "${confirmDeleteAttr.name}" เรียบร้อยแล้ว`,
        });
      }
      setConfirmDeleteAttr(null);
      await loadCatalog();
      onDataChanged?.();
    } catch (err) {
      setConfirmDeleteAttr(null);
      setActionFeedback({
        type: 'error',
        text: getErrorMessage(err),
      });
    } finally {
      setDeletingAttr(false);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="แค็ตตาล็อกและรหัส SKU มาตรฐาน"
        title="รายการสินค้า"
        subtitle="จัดการสินค้า (Product Code, Pattern) ต้นทุนต่อหน่วย ราคาขาย สีสินค้า (Stock SKU) พร้อมรหัส SKU มาตรฐานและรูปภาพ"
        actions={
          activeTab === 'products' ? (
            <button
              type="button"
              onClick={openCreateProductModal}
              className="wb-btn-primary"
            >
              <Plus className="h-4 w-4" />
              เพิ่มสินค้าใหม่
            </button>
          ) : undefined
        }
        tabs={
          <SegmentedControl<CatalogSubTab>
            size="md"
            ariaLabel="หมวดหมู่ย่อยหน้าสินค้า"
            value={activeTab}
            onChange={(next) => {
              setActiveTab(next);
              setActionFeedback(null);
            }}
            options={[
              {
                value: 'products',
                label: 'รายการสินค้า',
                count: products.length,
                icon: <Package className="h-3.5 w-3.5" />,
              },
              {
                value: 'attributes',
                label: 'ลายผ้าและสีมาตรฐาน',
                count: patterns.length + colors.length,
                icon: <Palette className="h-3.5 w-3.5" />,
              },
            ]}
          />
        }
      />

      {actionFeedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${
            actionFeedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span>{actionFeedback.text}</span>
          <button
            type="button"
            onClick={() => setActionFeedback(null)}
            className="shrink-0 text-xs font-medium underline opacity-80 hover:opacity-100"
          >
            ปิด
          </button>
        </div>
      )}

      {pageConflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>
              ข้อมูลถูกแก้ไขโดย{' '}
              <strong>{pageConflict.updatedByName ?? 'ผู้ใช้อื่น'}</strong>{' '}
              ระหว่างที่คุณดำเนินการ กรุณาโหลดข้อมูลล่าสุดก่อนทำรายการอีกครั้ง
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setPageConflict(null);
              void loadCatalog();
            }}
            className="wb-btn-secondary shrink-0 px-3 py-1.5 text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Reload Latest
          </button>
        </div>
      )}

      {loadError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          ไม่สามารถโหลดข้อมูลสินค้าได้: {loadError}
        </div>
      )}

      {activeTab === 'products' ? (
        <>
          <Card padding="sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative min-w-64 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="ค้นหารหัส SKU, Product Code, ลายผ้า, ชื่อสินค้า, สี หรือหมายเหตุ..."
                  className="wb-input pl-9"
                />
              </div>

              <SegmentedControl<'active' | 'all'>
                size="sm"
                ariaLabel="กรองสถานะสินค้า"
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  {
                    value: 'active',
                    label: 'ใช้งานอยู่',
                    count: activeProductCount,
                  },
                  {
                    value: 'all',
                    label: 'ทั้งหมด',
                    count: products.length,
                  },
                ]}
              />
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
                  ? 'เริ่มต้นเพิ่มสินค้า (Product Code + Pattern) เพื่อกำหนดต้นทุนและสร้างรหัส SKU รายสีมาตรฐาน'
                  : 'ลองเปลี่ยนคำค้นหาหรือเลือกดูสินค้าทั้งหมด'
              }
              action={
                products.length === 0 ? (
                  <button
                    type="button"
                    onClick={openCreateProductModal}
                    className="wb-btn-primary"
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
                    <tr>
                      <th className="wb-th w-10 text-center" />
                      <th className="wb-th">รหัส / ลาย</th>
                      <th className="wb-th">ชื่อสินค้า</th>
                      <th className="wb-th text-right">ต้นทุน (Unit Cost)</th>
                      <th className="wb-th text-right">ราคาขายอ้างอิง</th>
                      <th className="wb-th text-center">สี (Stock SKU)</th>
                      <th className="wb-th">สถานะ</th>
                      <th className="wb-th">หมายเหตุ</th>
                      <th className="wb-th text-right">จัดการ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredProducts.map((product) => {
                      const skus = skusByProductId.get(product.id) ?? [];
                      const isExpanded = expandedProductIds.has(product.id);

                      return (
                        <ProductGroupRows
                          key={product.id}
                          product={product}
                          skus={skus}
                          isExpanded={isExpanded}
                          uploadingSkuId={uploadingSkuId}
                          imageVersions={imageVersions}
                          fileInputRefs={fileInputRefs}
                          onToggleExpand={() => toggleExpand(product.id)}
                          onEditProduct={() => openEditProductModal(product)}
                          onToggleStatus={() =>
                            void handleToggleProductStatus(product)
                          }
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
        </>
      ) : (
        /* Attributes Sub-Tab: Patterns & Colors */
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Patterns Card */}
          <Card
            title="ลายผ้ามาตรฐาน (Patterns)"
            subtitle="ใช้ประกอบรหัส SKU อัตโนมัติ เช่น 3941-ช้าง-ดำ (ลบได้เฉพาะลายที่ยังไม่มีสินค้าใช้งาน)"
            headerBadge={
              <Badge variant="neutral">{patterns.length} ลาย</Badge>
            }
          >
            <form
              onSubmit={(e) => void handleAddAttributePattern(e)}
              className="mb-4 flex gap-2"
            >
              <input
                type="text"
                value={attrNewPattern}
                onChange={(e) => setAttrNewPattern(e.target.value)}
                placeholder="เพิ่มชื่อลายใหม่ เช่น ช้าง, ดอกไม้, ลายไทย..."
                className="wb-input flex-1"
              />
              <button
                type="submit"
                disabled={attrPatternSaving || !attrNewPattern.trim()}
                className="wb-btn-primary shrink-0"
              >
                <Plus className="h-4 w-4" />
                {attrPatternSaving ? 'กำลังเพิ่ม...' : 'เพิ่มลาย'}
              </button>
            </form>

            {patterns.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
                ยังไม่มีลายผ้าในระบบ
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {patterns.map((pat) => {
                  const isDefaultNone = pat === '(none)';
                  const usageCount = patternUsageCounts.get(pat) ?? 0;

                  return (
                    <li
                      key={pat}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm transition-colors hover:bg-slate-50/80"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Layers className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span className="truncate font-medium text-slate-900">
                          {isDefaultNone ? '(none) — ไม่มีลาย' : pat}
                        </span>
                        {isDefaultNone && (
                          <Badge variant="neutral">ค่าเริ่มต้น</Badge>
                        )}
                        {usageCount > 0 && (
                          <Badge variant="info">
                            ใช้กับ {usageCount} สินค้า
                          </Badge>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={isDefaultNone}
                        onClick={() =>
                          setConfirmDeleteAttr({ kind: 'pattern', name: pat })
                        }
                        title={
                          isDefaultNone
                            ? 'ไม่สามารถลบค่าเริ่มต้น (none) ได้'
                            : `ลบลายผ้า ${pat}`
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 transition hover:border-rose-200 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:border-slate-200 disabled:hover:bg-white"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        ลบ
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          {/* Colors Card */}
          <Card
            title="สีมาตรฐาน (Colors)"
            subtitle="ใช้ประกอบรหัส SKU รายสีมาตรฐาน (ลบได้เฉพาะสีที่ยังไม่มี Stock SKU ใช้งาน)"
            headerBadge={<Badge variant="neutral">{colors.length} สี</Badge>}
          >
            <form
              onSubmit={(e) => void handleAddAttributeColor(e)}
              className="mb-4 flex gap-2"
            >
              <input
                type="text"
                value={attrNewColor}
                onChange={(e) => setAttrNewColor(e.target.value)}
                placeholder="เพิ่มชื่อสีใหม่ เช่น ดำ, กรม, แดง, เขียว..."
                className="wb-input flex-1"
              />
              <button
                type="submit"
                disabled={attrColorSaving || !attrNewColor.trim()}
                className="wb-btn-primary shrink-0"
              >
                <Plus className="h-4 w-4" />
                {attrColorSaving ? 'กำลังเพิ่ม...' : 'เพิ่มสี'}
              </button>
            </form>

            {colors.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
                ยังไม่มีสีมาตรฐานในระบบ
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {colors.map((color) => {
                  const usageCount = colorUsageCounts.get(color) ?? 0;

                  return (
                    <li
                      key={color}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm transition-colors hover:bg-slate-50/80"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Palette className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span className="truncate font-medium text-slate-900">
                          {color}
                        </span>
                        {usageCount > 0 && (
                          <Badge variant="info">
                            ใช้กับ {usageCount} SKU
                          </Badge>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          setConfirmDeleteAttr({ kind: 'color', name: color })
                        }
                        title={`ลบสี ${color}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-rose-700 transition hover:border-rose-200 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        ลบ
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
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
          {productConflict && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-950"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  สินค้านี้ถูกแก้ไขโดย{' '}
                  <strong>
                    {productConflict.updatedByName ?? 'ผู้ใช้อื่น'}
                  </strong>{' '}
                  แล้ว (Version Conflict) กรุณาโหลดข้อมูลล่าสุดก่อนบันทึกใหม่
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleReloadLatestProduct()}
                className="wb-btn-secondary shrink-0 px-2.5 py-1 text-xs"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload Latest
              </button>
            </div>
          )}

          {productError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-800">
              {productError}
            </div>
          )}

          {editingProduct && editingProductAutoSkuCount > 0 && (
            <div className="flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50/80 px-3 py-2 text-xs text-sky-900">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700" />
              <span>
                การเปลี่ยนรหัสสินค้าหรือลายผ้าจะอัปเดตรหัส SKU มาตรฐานอัตโนมัติให้{' '}
                <strong className="tabular-nums">
                  {editingProductAutoSkuCount} สี
                </strong>{' '}
                (สีที่ตั้งค่า &quot;กำหนด SKU เอง&quot; จะคงเดิม)
              </span>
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
                className="wb-input"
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
                className="wb-input"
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
                    className="wb-input flex-1 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => void handleQuickAddPattern()}
                    disabled={patternSaving || !newPatternName.trim()}
                    className="wb-btn-primary px-3 py-1.5 text-xs"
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
              className="wb-input"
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
                className="wb-input tabular-nums"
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
                className="wb-input tabular-nums"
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
                    status: e.target.value === 'inactive' ? 'inactive' : 'active',
                  }))
                }
                className="wb-input"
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
              className="wb-input"
            />
          </div>

          {/* Quick Multi-Color Add (only when creating a new Product) */}
          {!editingProduct && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <Palette className="h-3.5 w-3.5 text-slate-500" />
                    <span>
                      เพิ่มหลายสีพร้อมกัน (Quick Multi-Color Add)
                    </span>
                    {selectedColors.length > 0 && (
                      <Badge variant="info">
                        เลือก {selectedColors.length} สี
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    เลือกสีเพื่อสร้าง Product และ Stock SKU ทุกสีพร้อมกันในครั้งเดียว
                    (หรือเว้นว่างเพื่อเพิ่มสีทีหลัง)
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  {colors.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedColors(
                          selectedColors.length === colors.length
                            ? []
                            : [...colors],
                        )
                      }
                      className="font-medium text-slate-600 hover:text-slate-900 hover:underline"
                    >
                      {selectedColors.length === colors.length
                        ? 'ล้างทั้งหมด'
                        : 'เลือกทั้งหมด'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setAddingMultiColor((v) => !v)}
                    className="font-medium text-sky-700 hover:underline"
                  >
                    {addingMultiColor ? 'ยกเลิก' : '+ เพิ่มสี'}
                  </button>
                </div>
              </div>

              {addingMultiColor && (
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newMultiColorName}
                    onChange={(e) => setNewMultiColorName(e.target.value)}
                    placeholder="ชื่อสีใหม่ เช่น ม่วง, ครีม"
                    className="wb-input flex-1 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => void handleQuickAddMultiColor()}
                    disabled={multiColorSaving || !newMultiColorName.trim()}
                    className="wb-btn-primary px-3 py-1.5 text-xs"
                  >
                    {multiColorSaving ? '...' : 'เพิ่ม'}
                  </button>
                </div>
              )}

              {colors.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-white px-3 py-3 text-center text-xs text-slate-500">
                  ยังไม่มีสีมาตรฐานในระบบ กด &quot;+ เพิ่มสี&quot; ด้านบนเพื่อเพิ่มสี
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {colors.map((color) => {
                    const checked = selectedColors.includes(color);
                    return (
                      <button
                        key={color}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => toggleMultiColor(color)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                          checked
                            ? 'border-[var(--wb-primary)] bg-[var(--wb-primary)] text-white shadow-xs'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3 shrink-0" />}
                        <span>{color}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedColors.length > 0 && (
                <div className="space-y-2 border-t border-slate-200/80 pt-2.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="text-xs font-medium text-slate-700">
                      จุดแจ้งเตือนสต็อกต่ำเริ่มต้น (ชิ้น):
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={multiColorThreshold}
                      onChange={(e) => setMultiColorThreshold(e.target.value)}
                      className="wb-input w-24 py-1 text-xs tabular-nums"
                    />
                  </div>
                  {productForm.product_code.trim() && (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-slate-500">
                        ตัวอย่างรหัส SKU ที่จะสร้าง ({selectedColors.length} รายการ):
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {selectedColors.map((color) => (
                          <SkuCodePill
                            key={color}
                            skuCode={formatStandardSku(
                              productForm.product_code.trim(),
                              productForm.pattern,
                              color,
                            )}
                            size="sm"
                            copyable={false}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2.5 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setProductModalOpen(false)}
              disabled={productSaving}
              className="wb-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={productSaving}
              className="wb-btn-primary"
            >
              {productSaving
                ? 'กำลังบันทึก...'
                : !editingProduct && selectedColors.length > 0
                  ? `บันทึกสินค้าและสร้าง ${selectedColors.length} สี`
                  : 'บันทึกข้อมูลสินค้า'}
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
          {skuConflict && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-950"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>
                  สีสินค้านี้ถูกแก้ไขโดย{' '}
                  <strong>{skuConflict.updatedByName ?? 'ผู้ใช้อื่น'}</strong>{' '}
                  แล้ว (Version Conflict) กรุณาโหลดข้อมูลล่าสุดก่อนบันทึกใหม่
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleReloadLatestSku()}
                className="wb-btn-secondary shrink-0 px-2.5 py-1 text-xs"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload Latest
              </button>
            </div>
          )}

          {skuError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-800">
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
              className="wb-input"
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
                  className="wb-input flex-1 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() => void handleQuickAddColor()}
                  disabled={colorSaving || !newColorName.trim()}
                  className="wb-btn-primary px-3 py-1.5 text-xs"
                >
                  {colorSaving ? '...' : 'เพิ่ม'}
                </button>
              </div>
            )}
          </div>

          {/* Standardized SKU Preview + Custom Override Toggle */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                {skuForm.is_custom_sku ? (
                  <Unlock className="h-3.5 w-3.5 text-amber-600" />
                ) : (
                  <Lock className="h-3.5 w-3.5 text-slate-500" />
                )}
                <span>รหัส SKU มาตรฐาน (Stock SKU Code)</span>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={skuForm.is_custom_sku}
                  onChange={(e) => handleToggleCustomSku(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-500"
                />
                <span>กำหนด SKU เอง</span>
              </label>
            </div>

            {!skuForm.is_custom_sku ? (
              <div className="mt-2.5 space-y-1.5">
                <div className="flex items-center gap-2">
                  {liveAutoSkuPreview ? (
                    <SkuCodePill
                      skuCode={liveAutoSkuPreview}
                      size="md"
                      copyable={false}
                    />
                  ) : (
                    <span className="rounded-md border border-dashed border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-400">
                      เลือกสีเพื่อดูตัวอย่างรหัส SKU อัตโนมัติ
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                    <Sparkles className="h-3 w-3" />
                    สร้างอัตโนมัติ
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-500">
                  ระบบสร้างจากรูปแบบ{' '}
                  <code className="rounded bg-white px-1 py-0.5 font-mono text-slate-700">
                    รหัส-ลาย-สี
                  </code>{' '}
                  (หรือ{' '}
                  <code className="rounded bg-white px-1 py-0.5 font-mono text-slate-700">
                    รหัส-สี
                  </code>{' '}
                  เมื่อไม่มีลาย) และอัปเดตอัตโนมัติหากมีการแก้ไขรหัสสินค้า ลาย หรือสี
                </p>
              </div>
            ) : (
              <div className="mt-2.5 space-y-1.5">
                <input
                  type="text"
                  value={skuForm.sku_code}
                  onChange={(e) =>
                    setSkuForm((prev) => ({
                      ...prev,
                      sku_code: e.target.value,
                    }))
                  }
                  placeholder={liveAutoSkuPreview || 'ระบุรหัส SKU เอง เช่น 3941-SPECIAL-BLK'}
                  className="wb-input font-mono text-sm"
                  required={skuForm.is_custom_sku}
                />
                <p className="text-[11px] leading-relaxed text-amber-800">
                  โหมดกำหนดเอง: รหัส SKU นี้จะไม่เปลี่ยนอัตโนมัติเมื่อแก้ไขรหัสสินค้าหรือลายผ้า
                  และต้องไม่ซ้ำกับ SKU อื่นในระบบ
                </p>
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
                className="wb-input tabular-nums"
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
                    status: e.target.value === 'inactive' ? 'inactive' : 'active',
                  }))
                }
                className="wb-input"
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
              className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border file:border-slate-300 file:bg-slate-50 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-700 hover:file:bg-slate-100"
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
              className="wb-input"
            />
          </div>

          <div className="flex justify-end gap-2.5 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setSkuModalOpen(false)}
              disabled={skuSaving}
              className="wb-btn-secondary"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={skuSaving}
              className="wb-btn-primary"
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
            ? `ต้องการลบรูปภาพของสี "${confirmRemovePhotoSku.color}" (${confirmRemovePhotoSku.sku_code}) ออกจากระบบใช่หรือไม่?`
            : ''
        }
        confirmLabel="ลบรูปภาพ"
        variant="danger"
        loading={removingPhoto}
        onConfirm={() => void handleConfirmRemovePhoto()}
        onCancel={() => setConfirmRemovePhotoSku(null)}
      />

      <ConfirmDialog
        open={confirmDeleteAttr !== null}
        title={
          confirmDeleteAttr?.kind === 'pattern'
            ? 'ยืนยันการลบลายผ้า'
            : 'ยืนยันการลบสีมาตรฐาน'
        }
        message={
          confirmDeleteAttr
            ? `ต้องการลบ${confirmDeleteAttr.kind === 'pattern' ? 'ลายผ้า' : 'สีมาตรฐาน'} "${confirmDeleteAttr.name}" ออกจากรายการมาตรฐานใช่หรือไม่? (หากมีการใช้งานอยู่ระบบจะไม่อนุญาตให้ลบ)`
            : ''
        }
        confirmLabel="ยืนยันลบ"
        variant="danger"
        loading={deletingAttr}
        onConfirm={() => void handleConfirmDeleteAttribute()}
        onCancel={() => setConfirmDeleteAttr(null)}
      />
    </div>
  );
}

interface ProductGroupRowsProps {
  product: ProductRow;
  skus: StockSkuRow[];
  isExpanded: boolean;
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
        className={`transition-colors hover:bg-slate-50/90 ${
          product.status === 'inactive' ? 'bg-slate-50/50 opacity-75' : ''
        }`}
      >
        <td className="px-3 py-3 text-center">
          <button
            type="button"
            onClick={onToggleExpand}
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
            className="tabular-nums inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
          >
            {skus.length} สี
          </button>
        </td>
        <td className="px-4 py-3">
          <Badge
            dot
            variant={product.status === 'active' ? 'success' : 'neutral'}
          >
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
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
            >
              + เพิ่มสี
            </button>
            <button
              type="button"
              onClick={onEditProduct}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
            >
              แก้ไข
            </button>
            <button
              type="button"
              onClick={onToggleStatus}
              className="rounded-lg px-2 py-1 text-xs text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
            >
              {product.status === 'active' ? 'ปิด' : 'เปิด'}
            </button>
          </div>
        </td>
      </tr>

      {isExpanded && (
        <tr className="bg-slate-50/70">
          <td colSpan={9} className="px-6 py-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-700">
                  รายการสีและรหัส SKU มาตรฐาน — {product.product_code} (
                  {product.pattern})
                </div>
                <button
                  type="button"
                  onClick={onAddSku}
                  className="wb-btn-primary px-3 py-1.5 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  เพิ่มสีใหม่
                </button>
              </div>

              {skus.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
                  ยังไม่มีสี (Stock SKU) สำหรับสินค้านี้ — กด &quot;+ เพิ่มสีใหม่&quot;
                  เพื่อสร้างรหัส SKU มาตรฐานและแนบรูปภาพรายสี
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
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
                            alt={`${product.product_code} ${product.pattern} ${sku.color}`}
                            size="lg"
                            cacheKey={imageVersions[sku.id]}
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-slate-900">
                                สี{sku.color}
                              </span>
                              <SkuCodePill
                                skuCode={sku.sku_code}
                                isCustom={Boolean(sku.is_custom_sku)}
                                size="sm"
                              />
                              <Badge
                                dot
                                variant={
                                  sku.status === 'active' ? 'success' : 'neutral'
                                }
                              >
                                {sku.status === 'active' ? 'ใช้งาน' : 'ปิดใช้งาน'}
                              </Badge>
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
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
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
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
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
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
