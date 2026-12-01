import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  DatabaseBackup,
  Palette,
  Plus,
  RotateCcw,
  Shapes,
  Store,
  Tag,
  Trash2,
} from 'lucide-react';
import {
  addChannel,
  addColor,
  addPattern,
  deleteColorAlias,
  deleteSkuAlias,
  listChannels,
  listColorAliases,
  listColors,
  listPatterns,
  listProducts,
  listSkuAliases,
  type BackupResult,
  type ColorAliasRow,
  type ProductRow,
  type RestoreResult,
  type SkuAliasRow,
} from '../../db';
import { pickAndExportBackup, pickAndRestoreBackup } from '../../services';

export interface SettingsBackupPageProps {
  onRestored?: () => void;
}

function formatTimestamp(isoOrSqlite: string): string {
  const parsed = new Date(isoOrSqlite);
  if (Number.isNaN(parsed.getTime())) {
    return isoOrSqlite;
  }
  return parsed.toLocaleString('th-TH', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function formatProductLabel(product: ProductRow | undefined, productId: number): string {
  if (!product) return `Product #${productId}`;
  const pat = product.pattern === '(none)' ? '(none)' : product.pattern;
  const base = `${product.product_code} • ${pat}`;
  return product.name ? `${base} (${product.name})` : base;
}

export function SettingsBackupPage({ onRestored }: SettingsBackupPageProps) {
  // Backup & Restore state
  const [backupBusy, setBackupBusy] = useState<boolean>(false);
  const [restoreBusy, setRestoreBusy] = useState<boolean>(false);
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState<boolean>(false);
  const [lastBackup, setLastBackup] = useState<BackupResult | null>(null);
  const [lastRestore, setLastRestore] = useState<RestoreResult | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  // Reference Data state
  const [patterns, setPatterns] = useState<string[]>([]);
  const [colors, setColors] = useState<string[]>([]);
  const [channels, setChannels] = useState<string[]>([]);
  const [newPattern, setNewPattern] = useState<string>('');
  const [newColor, setNewColor] = useState<string>('');
  const [newChannel, setNewChannel] = useState<string>('');
  const [refError, setRefError] = useState<string | null>(null);
  const [refBusy, setRefBusy] = useState<boolean>(false);

  // Alias Rules state
  const [skuAliases, setSkuAliases] = useState<SkuAliasRow[]>([]);
  const [colorAliases, setColorAliases] = useState<ColorAliasRow[]>([]);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [aliasLoading, setAliasLoading] = useState<boolean>(true);
  const [aliasError, setAliasError] = useState<string | null>(null);
  const [deletingSkuId, setDeletingSkuId] = useState<number | null>(null);
  const [deletingColorId, setDeletingColorId] = useState<number | null>(null);

  const productById = useMemo(() => {
    const map = new Map<number, ProductRow>();
    for (const p of products) {
      map.set(p.id, p);
    }
    return map;
  }, [products]);

  const loadAllSettingsData = useCallback(async () => {
    setAliasLoading(true);
    setAliasError(null);
    setRefError(null);
    try {
      const [pats, cols, chs, skuList, colorList, prodList] = await Promise.all([
        listPatterns(),
        listColors(),
        listChannels(),
        listSkuAliases(),
        listColorAliases(),
        listProducts(true),
      ]);
      setPatterns(pats);
      setColors(cols);
      setChannels(chs);
      setSkuAliases(skuList);
      setColorAliases(colorList);
      setProducts(prodList);
    } catch (err) {
      setAliasError(err instanceof Error ? err.message : String(err));
    } finally {
      setAliasLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAllSettingsData();
  }, [loadAllSettingsData]);

  // --- Backup & Restore Handlers ---
  const handleExportBackup = async () => {
    setBackupBusy(true);
    setBackupError(null);
    try {
      const result = await pickAndExportBackup();
      if (result) {
        setLastBackup(result);
      }
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err));
    } finally {
      setBackupBusy(false);
    }
  };

  const handleConfirmRestore = async () => {
    setConfirmRestoreOpen(false);
    setRestoreBusy(true);
    setBackupError(null);
    try {
      const result = await pickAndRestoreBackup();
      if (result) {
        setLastRestore(result);
        await loadAllSettingsData();
        onRestored?.();
      }
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestoreBusy(false);
    }
  };

  // --- Reference Data Handlers ---
  const handleAddPattern = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newPattern.trim();
    if (!trimmed) {
      setRefError('กรุณาระบุชื่อลาย (Pattern) ก่อนบันทึก');
      return;
    }
    setRefBusy(true);
    setRefError(null);
    try {
      await addPattern(trimmed);
      setNewPattern('');
      setPatterns(await listPatterns());
    } catch (err) {
      setRefError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefBusy(false);
    }
  };

  const handleAddColor = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newColor.trim();
    if (!trimmed) {
      setRefError('กรุณาระบุชื่อสี (Color) ก่อนบันทึก');
      return;
    }
    setRefBusy(true);
    setRefError(null);
    try {
      await addColor(trimmed);
      setNewColor('');
      setColors(await listColors());
    } catch (err) {
      setRefError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefBusy(false);
    }
  };

  const handleAddChannel = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newChannel.trim();
    if (!trimmed) {
      setRefError('กรุณาระบุชื่อช่องทาง (Channel) ก่อนบันทึก');
      return;
    }
    setRefBusy(true);
    setRefError(null);
    try {
      await addChannel(trimmed);
      setNewChannel('');
      setChannels(await listChannels());
    } catch (err) {
      setRefError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefBusy(false);
    }
  };

  // --- Alias Delete Handlers ---
  const handleDeleteSkuAlias = async (id: number) => {
    setDeletingSkuId(id);
    setAliasError(null);
    try {
      await deleteSkuAlias(id);
      setSkuAliases((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setAliasError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingSkuId(null);
    }
  };

  const handleDeleteColorAlias = async (id: number) => {
    setDeletingColorId(id);
    setAliasError(null);
    try {
      await deleteColorAlias(id);
      setColorAliases((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setAliasError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingColorId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-stone-900">
          ตั้งค่าและสำรองข้อมูล
        </h1>
        <p className="mt-1 text-sm text-stone-600">
          สำรอง/กู้คืนฐานข้อมูลและรูปภาพ (.zip), จัดการข้อมูลอ้างอิง (Pattern, Color, Channel) และกฎการจับคู่อัตโนมัติ (Alias Rules)
        </p>
      </div>

      {/* Section 1: Backup & Restore (.zip) */}
      <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-xs">
        <div className="flex items-start gap-3">
          <div className="rounded-lg bg-stone-100 p-2.5 text-stone-700">
            <DatabaseBackup className="h-5 w-5" />
          </div>
          <div className="flex-1">
            <h2 className="text-base font-semibold text-stone-900">
              สำรองและกู้คืนข้อมูล (.zip Backup &amp; Restore)
            </h2>
            <p className="mt-0.5 text-sm text-stone-600">
              ไฟล์สำรองจะรวมฐานข้อมูล SQLite และรูปภาพสินค้าทั้งหมดในโฟลเดอร์ images/ ไว้ในไฟล์ .zip เดียว
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void handleExportBackup()}
            disabled={backupBusy || restoreBusy}
            className="inline-flex items-center gap-2 rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-stone-800 disabled:opacity-50"
          >
            <Archive className="h-4 w-4" />
            {backupBusy ? 'กำลังสร้างไฟล์สำรอง...' : 'สำรองข้อมูล (.zip)'}
          </button>

          <button
            type="button"
            onClick={() => setConfirmRestoreOpen(true)}
            disabled={backupBusy || restoreBusy}
            className="inline-flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-medium text-rose-800 transition hover:bg-rose-100 disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
            {restoreBusy ? 'กำลังกู้คืนข้อมูล...' : 'กู้คืนข้อมูลจาก (.zip)'}
          </button>
        </div>

        {/* Explicit Restore Confirmation Dialog / Panel */}
        {confirmRestoreOpen && (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="restore-warning-title"
            className="mt-4 rounded-xl border border-rose-300 bg-rose-50 p-4"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
              <div className="flex-1 space-y-3">
                <div>
                  <h3
                    id="restore-warning-title"
                    className="text-sm font-semibold text-rose-950"
                  >
                    ยืนยันการกู้คืนข้อมูลจากไฟล์สำรอง
                  </h3>
                  <p className="mt-1 text-sm font-medium text-rose-800">
                    ข้อมูลปัจจุบันและรูปภาพทั้งหมดจะถูกแทนที่ด้วยไฟล์สำรอง
                  </p>
                  <p className="mt-0.5 text-xs text-rose-700">
                    แนะนำให้กด “สำรองข้อมูล (.zip)” เก็บไว้ก่อนหากมีการเปลี่ยนแปลงข้อมูลล่าสุด
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleConfirmRestore()}
                    className="rounded-lg bg-rose-700 px-3.5 py-1.5 text-sm font-medium text-white transition hover:bg-rose-800"
                  >
                    ยืนยันเลือกไฟล์และกู้คืนข้อมูล
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRestoreOpen(false)}
                    className="rounded-lg border border-stone-300 bg-white px-3.5 py-1.5 text-sm font-medium text-stone-700 transition hover:bg-stone-50"
                  >
                    ยกเลิก
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {backupError && (
          <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
            เกิดข้อผิดพลาด: {backupError}
          </div>
        )}

        {lastBackup && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              สำรองข้อมูลเรียบร้อยแล้ว
            </div>
            <dl className="mt-2 grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-3">
              <div className="sm:col-span-3">
                <dt className="inline font-medium text-emerald-800">ตำแหน่งไฟล์: </dt>
                <dd className="inline font-mono break-all text-emerald-950">
                  {lastBackup.dest_zip_path}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">จำนวนรูปภาพ: </dt>
                <dd className="inline tabular-nums">
                  {lastBackup.image_count.toLocaleString('th-TH')} ไฟล์
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">เวลาที่สำรอง: </dt>
                <dd className="inline">{formatTimestamp(lastBackup.manifest.exported_at)}</dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">Schema Version: </dt>
                <dd className="inline tabular-nums">v{lastBackup.manifest.schema_version}</dd>
              </div>
            </dl>
          </div>
        )}

        {lastRestore && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              กู้คืนข้อมูลเรียบร้อยแล้ว
            </div>
            <dl className="mt-2 grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-3">
              <div>
                <dt className="inline font-medium text-emerald-800">รูปภาพที่กู้คืน: </dt>
                <dd className="inline tabular-nums">
                  {lastRestore.restored_image_count.toLocaleString('th-TH')} ไฟล์
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">เวลาของไฟล์สำรอง: </dt>
                <dd className="inline">{formatTimestamp(lastRestore.manifest.exported_at)}</dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">Schema Version: </dt>
                <dd className="inline tabular-nums">v{lastRestore.manifest.schema_version}</dd>
              </div>
            </dl>
          </div>
        )}
      </section>

      {/* Section 2: Extensible Reference Data */}
      <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-xs">
        <div>
          <h2 className="text-base font-semibold text-stone-900">
            จัดการข้อมูลอ้างอิง (Extensible Reference Data)
          </h2>
          <p className="mt-0.5 text-xs text-stone-500">
            เพิ่มลายผ้า (Pattern), สีมาตรฐาน (Color) และช่องทางขาย (Channel) เพื่อใช้งานทั่วทั้งแอปโดยไม่ต้องแก้โค้ด
          </p>
        </div>

        {refError && (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm text-rose-800">
            {refError}
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Patterns */}
          <div className="flex flex-col justify-between rounded-xl border border-stone-200 bg-stone-50/50 p-4">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
                <Shapes className="h-4 w-4 text-stone-600" />
                ลายผ้า (Patterns)
                <span className="ml-auto rounded-full bg-stone-200 px-2 py-0.5 text-xs font-medium text-stone-700 tabular-nums">
                  {patterns.length}
                </span>
              </h3>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {patterns.map((p) => (
                  <span
                    key={p}
                    className="rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-800"
                  >
                    {p}
                  </span>
                ))}
              </div>
            </div>

            <form onSubmit={(e) => void handleAddPattern(e)} className="mt-4 flex gap-2">
              <input
                type="text"
                value={newPattern}
                onChange={(e) => setNewPattern(e.target.value)}
                placeholder="เช่น พื้น, จุด..."
                className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900 focus:border-stone-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={refBusy}
                className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-stone-800 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                เพิ่ม
              </button>
            </form>
          </div>

          {/* Colors */}
          <div className="flex flex-col justify-between rounded-xl border border-stone-200 bg-stone-50/50 p-4">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
                <Palette className="h-4 w-4 text-stone-600" />
                สีมาตรฐาน (Colors)
                <span className="ml-auto rounded-full bg-stone-200 px-2 py-0.5 text-xs font-medium text-stone-700 tabular-nums">
                  {colors.length}
                </span>
              </h3>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {colors.map((c) => (
                  <span
                    key={c}
                    className="rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-800"
                  >
                    {c}
                  </span>
                ))}
              </div>
            </div>

            <form onSubmit={(e) => void handleAddColor(e)} className="mt-4 flex gap-2">
              <input
                type="text"
                value={newColor}
                onChange={(e) => setNewColor(e.target.value)}
                placeholder="เช่น ชมพู, ม่วง..."
                className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900 focus:border-stone-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={refBusy}
                className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-stone-800 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                เพิ่ม
              </button>
            </form>
          </div>

          {/* Channels */}
          <div className="flex flex-col justify-between rounded-xl border border-stone-200 bg-stone-50/50 p-4">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
                <Store className="h-4 w-4 text-stone-600" />
                ช่องทางขาย (Channels)
                <span className="ml-auto rounded-full bg-stone-200 px-2 py-0.5 text-xs font-medium text-stone-700 tabular-nums">
                  {channels.length}
                </span>
              </h3>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {channels.map((ch) => (
                  <span
                    key={ch}
                    className="rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-800"
                  >
                    {ch}
                  </span>
                ))}
              </div>
            </div>

            <form onSubmit={(e) => void handleAddChannel(e)} className="mt-4 flex gap-2">
              <input
                type="text"
                value={newChannel}
                onChange={(e) => setNewChannel(e.target.value)}
                placeholder="เช่น Lazada, Line..."
                className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-900 focus:border-stone-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={refBusy}
                className="inline-flex items-center gap-1 rounded-lg bg-stone-900 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-stone-800 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                เพิ่ม
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* Section 3: Saved Alias Rules */}
      <section className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-stone-900">
            กฎการจับคู่อัตโนมัติ (Saved Alias Rules)
          </h2>
          <p className="mt-0.5 text-xs text-stone-500">
            กฎที่บันทึกจากการแก้ไขในหน้า Needs Attention เพื่อจับคู่การนำเข้าไฟล์ครั้งถัดไปโดยอัตโนมัติ
          </p>
        </div>

        {aliasError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
            เกิดข้อผิดพลาดในการจัดการกฎ Alias: {aliasError}
          </div>
        )}

        {/* SKU Aliases Table */}
        <div className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-xs">
          <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
              <Tag className="h-4 w-4 text-stone-600" />
              SKU Aliases
              <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700 tabular-nums">
                {skuAliases.length}
              </span>
            </h3>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-stone-200 text-sm">
              <thead className="bg-stone-50 text-xs font-semibold text-stone-600">
                <tr>
                  <th className="px-5 py-2.5 text-left">ช่องทาง</th>
                  <th className="px-5 py-2.5 text-left">จับคู่จาก</th>
                  <th className="px-5 py-2.5 text-left">ข้อความต้นทาง (Normalized)</th>
                  <th className="px-5 py-2.5 text-left">สินค้าปลายทาง (Product)</th>
                  <th className="px-5 py-2.5 text-left">วันที่บันทึก</th>
                  <th className="px-5 py-2.5 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 bg-white">
                {aliasLoading ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-6 text-center text-stone-500">
                      กำลังโหลด...
                    </td>
                  </tr>
                ) : skuAliases.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-6 text-center text-stone-500">
                      ยังไม่มีกฎ SKU Alias ที่บันทึกไว้
                    </td>
                  </tr>
                ) : (
                  skuAliases.map((alias) => {
                    const targetProduct = productById.get(alias.product_id);
                    return (
                      <tr key={alias.id} className="hover:bg-stone-50/70">
                        <td className="px-5 py-2.5 text-stone-700">
                          {alias.channel ?? (
                            <span className="text-xs text-stone-500">ทุกช่องทาง</span>
                          )}
                        </td>
                        <td className="px-5 py-2.5">
                          <span className="rounded bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700">
                            {alias.match_type === 'seller_sku'
                              ? 'Seller SKU'
                              : 'ชื่อสินค้า'}
                          </span>
                        </td>
                        <td className="px-5 py-2.5 font-mono text-xs text-stone-800">
                          {alias.raw_value_norm}
                        </td>
                        <td className="px-5 py-2.5 font-medium text-stone-900">
                          {formatProductLabel(targetProduct, alias.product_id)}
                        </td>
                        <td className="px-5 py-2.5 text-xs text-stone-500">
                          {formatTimestamp(alias.created_at)}
                        </td>
                        <td className="px-5 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeleteSkuAlias(alias.id)}
                            disabled={deletingSkuId === alias.id}
                            className="inline-flex items-center gap-1 rounded-md border border-stone-200 px-2.5 py-1 text-xs font-medium text-rose-700 transition hover:border-rose-200 hover:bg-rose-50 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            ลบ
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Color Aliases Table */}
        <div className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-xs">
          <div className="flex items-center justify-between border-b border-stone-200 px-5 py-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
              <Palette className="h-4 w-4 text-stone-600" />
              Color Aliases
              <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-700 tabular-nums">
                {colorAliases.length}
              </span>
            </h3>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-stone-200 text-sm">
              <thead className="bg-stone-50 text-xs font-semibold text-stone-600">
                <tr>
                  <th className="px-5 py-2.5 text-left">ตัวเลือกต้นทาง (Normalized Variation)</th>
                  <th className="px-5 py-2.5 text-left">สีมาตรฐาน (Color)</th>
                  <th className="px-5 py-2.5 text-left">วันที่บันทึก</th>
                  <th className="px-5 py-2.5 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 bg-white">
                {aliasLoading ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-6 text-center text-stone-500">
                      กำลังโหลด...
                    </td>
                  </tr>
                ) : colorAliases.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-6 text-center text-stone-500">
                      ยังไม่มีกฎ Color Alias ที่บันทึกไว้
                    </td>
                  </tr>
                ) : (
                  colorAliases.map((alias) => (
                    <tr key={alias.id} className="hover:bg-stone-50/70">
                      <td className="px-5 py-2.5 font-mono text-xs text-stone-800">
                        {alias.raw_variation_norm}
                      </td>
                      <td className="px-5 py-2.5">
                        <span className="rounded-md bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-900">
                          {alias.color}
                        </span>
                      </td>
                      <td className="px-5 py-2.5 text-xs text-stone-500">
                        {formatTimestamp(alias.created_at)}
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => void handleDeleteColorAlias(alias.id)}
                          disabled={deletingColorId === alias.id}
                          className="inline-flex items-center gap-1 rounded-md border border-stone-200 px-2.5 py-1 text-xs font-medium text-rose-700 transition hover:border-rose-200 hover:bg-rose-50 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          ลบ
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
