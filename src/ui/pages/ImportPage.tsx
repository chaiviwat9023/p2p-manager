import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileSpreadsheet,
  History,
  Loader2,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type { MarketplaceChannel } from '../../core';
import {
  listImportBatches,
  listNeedsAttentionLines,
  type ImportBatchRow,
} from '../../db';
import {
  commitMarketplaceImport,
  pickXlsxFile,
  previewMarketplaceImport,
  rollbackImportBatch,
  type ImportPreviewReport,
} from '../../services';

export interface ImportPageProps {
  onImported?: () => void;
  onOpenAttention?: () => void;
}

interface CommitResultBanner {
  batchId: number;
  channel: MarketplaceChannel;
  periodLabel: string;
  filename: string;
  affectsStock: boolean;
  rowCount: number;
  insertedCount: number;
  updatedCount: number;
  unresolvedCount: number;
}

function getDefaultPeriodLabel(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  return `${yyyy}-${mm}`;
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('th-TH').format(value);
}

function formatCurrency(value: number): string {
  return new Intl.NumberFormat('th-TH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatTimestamp(value: string): string {
  if (!value) return '-';
  return value.replace('T', ' ').slice(0, 19);
}

export function ImportPage({ onImported, onOpenAttention }: ImportPageProps) {
  const [channel, setChannel] = useState<MarketplaceChannel>('Shopee');
  const [periodLabel, setPeriodLabel] = useState<string>(getDefaultPeriodLabel);
  const [affectsStock, setAffectsStock] = useState<boolean>(true);

  const [preview, setPreview] = useState<ImportPreviewReport | null>(null);
  const [isParsing, setIsParsing] = useState<boolean>(false);
  const [isCommitting, setIsCommitting] = useState<boolean>(false);
  const [commitResult, setCommitResult] = useState<CommitResultBanner | null>(null);

  const [batches, setBatches] = useState<ImportBatchRow[]>([]);
  const [isLoadingBatches, setIsLoadingBatches] = useState<boolean>(true);
  const [confirmDeleteBatchId, setConfirmDeleteBatchId] = useState<number | null>(null);
  const [deletingBatchId, setDeletingBatchId] = useState<number | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadBatches = useCallback(async () => {
    setIsLoadingBatches(true);
    try {
      const rows = await listImportBatches();
      setBatches(rows);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `ไม่สามารถโหลดประวัตินำเข้าได้: ${err.message}`
          : 'ไม่สามารถโหลดประวัตินำเข้าได้',
      );
    } finally {
      setIsLoadingBatches(false);
    }
  }, []);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  const handleChannelChange = (nextChannel: MarketplaceChannel) => {
    setChannel(nextChannel);
    setPreview(null);
    setCommitResult(null);
    setErrorMsg(null);
  };

  const handlePeriodChange = (nextPeriod: string) => {
    setPeriodLabel(nextPeriod);
    setPreview((prev) => (prev ? { ...prev, periodLabel: nextPeriod } : null));
  };

  const handleAffectsStockChange = (checked: boolean) => {
    setAffectsStock(checked);
    setPreview((prev) => (prev ? { ...prev, affectsStock: checked } : null));
  };

  const runPreviewFromBuffer = async (filename: string, buffer: Uint8Array) => {
    setIsParsing(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setCommitResult(null);

    const normalizedPeriod = periodLabel.trim() || getDefaultPeriodLabel();
    if (!periodLabel.trim()) {
      setPeriodLabel(normalizedPeriod);
    }

    try {
      const report = await previewMarketplaceImport({
        channel,
        buffer,
        filename,
        periodLabel: normalizedPeriod,
        affectsStock,
      });
      setPreview(report);
    } catch (err) {
      setPreview(null);
      setErrorMsg(
        err instanceof Error
          ? `อ่านไฟล์ "${filename}" ไม่สำเร็จ: ${err.message}`
          : `อ่านไฟล์ "${filename}" ไม่สำเร็จ`,
      );
    } finally {
      setIsParsing(false);
    }
  };

  const handlePickFileClick = async () => {
    setErrorMsg(null);
    if (!isTauriRuntime()) {
      fileInputRef.current?.click();
      return;
    }

    try {
      const picked = await pickXlsxFile();
      if (!picked) return;
      await runPreviewFromBuffer(picked.filename, picked.buffer);
    } catch (err) {
      // If Tauri dialog fails outside desktop shell, fall back to browser file input.
      if (fileInputRef.current && !isTauriRuntime()) {
        fileInputRef.current.click();
        return;
      }
      setErrorMsg(
        err instanceof Error ? `ไม่สามารถเปิดไฟล์ได้: ${err.message}` : 'ไม่สามารถเปิดไฟล์ได้',
      );
    }
  };

  const handleWebFileSelected = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    try {
      const arrayBuffer = await file.arrayBuffer();
      await runPreviewFromBuffer(file.name, new Uint8Array(arrayBuffer));
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? `ไม่สามารถอ่านไฟล์ได้: ${err.message}` : 'ไม่สามารถอ่านไฟล์ได้',
      );
    }
  };

  const handleConfirmImport = async () => {
    if (!preview) return;
    const trimmedPeriod = periodLabel.trim();
    if (!trimmedPeriod) {
      setErrorMsg('กรุณาระบุงวด/เดือน (เช่น 2026-05) ก่อนยืนยันนำเข้าข้อมูล');
      return;
    }

    setIsCommitting(true);
    setErrorMsg(null);
    setStatusMsg(null);

    try {
      const payload: ImportPreviewReport = {
        ...preview,
        periodLabel: trimmedPeriod,
        affectsStock,
      };
      const result = await commitMarketplaceImport(payload);

      let unresolvedCount = payload.summary.attention_lines;
      try {
        const attentionLines = await listNeedsAttentionLines();
        unresolvedCount = attentionLines.length;
      } catch {
        // Fall back to preview attention line count if follow-up query fails.
      }

      setCommitResult({
        batchId: result.batch_id,
        channel: payload.channel,
        periodLabel: payload.periodLabel,
        filename: payload.filename,
        affectsStock: payload.affectsStock,
        rowCount: result.row_count,
        insertedCount: result.inserted_count,
        updatedCount: result.updated_count,
        unresolvedCount,
      });
      setPreview(null);
      await loadBatches();
      onImported?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `นำเข้าข้อมูลไม่สำเร็จ: ${err.message}`
          : 'นำเข้าข้อมูลไม่สำเร็จ',
      );
    } finally {
      setIsCommitting(false);
    }
  };

  const handleConfirmRollback = async (batch: ImportBatchRow) => {
    setDeletingBatchId(batch.id);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await rollbackImportBatch(batch.id);
      setConfirmDeleteBatchId(null);
      setStatusMsg(
        `ลบชุดนำเข้า #${batch.id} (${batch.channel} · ${batch.period_label}) เรียบร้อยแล้ว`,
      );
      await loadBatches();
      onImported?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `ไม่สามารถลบชุดนำเข้าได้: ${err.message}`
          : 'ไม่สามารถลบชุดนำเข้าได้',
      );
    } finally {
      setDeletingBatchId(null);
    }
  };

  const totalPreviewIssues = preview
    ? preview.issueCounts.no_product_code +
      preview.issueCounts.missing_product_or_cost +
      preview.issueCounts.unmatched_color
    : 0;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">
            นำเข้าไฟล์ยอดขาย Shopee / TikTok
          </h1>
          <p className="mt-1 text-sm text-stone-600">
            อัปโหลดไฟล์คำสั่งซื้อ (.xlsx) เพื่อคำนวณต้นทุน COGS และตัดสต็อกอัตโนมัติ (รองรับการนำเข้าซ้ำโดยไม่ออกยอดซ้ำ)
          </p>
        </div>
      </div>

      {/* Privacy Notice Banner */}
      <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-sm text-emerald-950">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
        <div>
          <p className="font-medium text-emerald-900">
            นโยบายความเป็นส่วนตัว (Zero Buyer PII)
          </p>
          <p className="mt-0.5 text-emerald-800">
            ระบบอ่านเฉพาะคอลัมน์คำสั่งซื้อ รหัส Seller SKU ชื่อสินค้า ตัวเลือก และจำนวนสินค้าเท่านั้น
            จะไม่อ่าน ไม่บันทึก และไม่แสดงข้อมูลส่วนบุคคลของผู้ซื้อ (ชื่อผู้รับ เบอร์โทรศัพท์ หรือที่อยู่จัดส่ง)
          </p>
        </div>
      </div>

      {/* Error / Status Alerts */}
      {errorMsg && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-xs font-medium text-rose-700 hover:text-rose-900"
          >
            ปิด
          </button>
        </div>
      )}

      {statusMsg && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-stone-200 bg-stone-100 px-4 py-3 text-sm text-stone-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{statusMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="text-xs font-medium text-stone-600 hover:text-stone-900"
          >
            ปิด
          </button>
        </div>
      )}

      {/* Commit Result Banner */}
      {commitResult && (
        <div className="rounded-xl border border-emerald-200 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" />
              <div>
                <h2 className="text-base font-semibold text-stone-900">
                  นำเข้าข้อมูลสำเร็จ (Batch #{commitResult.batchId})
                </h2>
                <p className="mt-1 text-sm text-stone-600">
                  {commitResult.channel} · งวด <span className="font-medium text-stone-800">{commitResult.periodLabel}</span> ·{' '}
                  <span className="font-medium text-stone-800">{commitResult.filename}</span> ·{' '}
                  {commitResult.affectsStock ? 'ตัดสต็อกอัตโนมัติ' : 'คำนวณต้นทุนอย่างเดียว'}
                </p>
                <div className="mt-2 flex flex-wrap gap-3 text-sm tabular-nums">
                  <span className="rounded-md bg-emerald-50 px-2.5 py-1 font-medium text-emerald-800">
                    เพิ่มใหม่ {formatNumber(commitResult.insertedCount)} รายการ
                  </span>
                  <span className="rounded-md bg-sky-50 px-2.5 py-1 font-medium text-sky-800">
                    อัปเดตเดิม {formatNumber(commitResult.updatedCount)} รายการ
                  </span>
                  <span className="rounded-md bg-stone-100 px-2.5 py-1 text-stone-700">
                    รวมทั้งหมด {formatNumber(commitResult.rowCount)} รายการ
                  </span>
                </div>
              </div>
            </div>

            {commitResult.unresolvedCount > 0 && onOpenAttention && (
              <button
                type="button"
                onClick={onOpenAttention}
                className="inline-flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-medium text-white shadow-xs transition hover:bg-amber-700"
              >
                <span>
                  ไปจัดการรายการรอตรวจสอบ ({formatNumber(commitResult.unresolvedCount)})
                </span>
                <ArrowRight className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Import Form Card */}
      <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-xs">
        <h2 className="text-base font-semibold text-stone-900">
          1. เลือกช่องทางและไฟล์รายงานคำสั่งซื้อ
        </h2>

        <div className="mt-4 grid gap-5 lg:grid-cols-12">
          {/* Channel Selector */}
          <div className="lg:col-span-6">
            <label className="block text-sm font-medium text-stone-700">
              ช่องทางการขาย (Channel)
            </label>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleChannelChange('Shopee')}
                className={`rounded-xl border p-3.5 text-left transition ${
                  channel === 'Shopee'
                    ? 'border-orange-500 bg-orange-50/70 ring-1 ring-orange-500'
                    : 'border-stone-200 bg-white hover:border-stone-300 hover:bg-stone-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-stone-900">Shopee</span>
                  <span className="rounded bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-800">
                    orders
                  </span>
                </div>
                <p className="mt-1 text-xs text-stone-600">
                  ไฟล์ .xlsx ชีต <code className="font-mono">orders</code> (หัวตารางภาษาไทย แถว 1)
                </p>
              </button>

              <button
                type="button"
                onClick={() => handleChannelChange('TikTok')}
                className={`rounded-xl border p-3.5 text-left transition ${
                  channel === 'TikTok'
                    ? 'border-stone-900 bg-stone-100/90 ring-1 ring-stone-900'
                    : 'border-stone-200 bg-white hover:border-stone-300 hover:bg-stone-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-stone-900">TikTok</span>
                  <span className="rounded bg-stone-200 px-2 py-0.5 text-xs font-medium text-stone-800">
                    OrderSKUList
                  </span>
                </div>
                <p className="mt-1 text-xs text-stone-600">
                  ไฟล์ .xlsx ชีต <code className="font-mono">OrderSKUList</code> (ข้ามแถวที่ 2 อัตโนมัติ)
                </p>
              </button>
            </div>
          </div>

          {/* Period Label */}
          <div className="lg:col-span-3">
            <label
              htmlFor="import-period-label"
              className="block text-sm font-medium text-stone-700"
            >
              งวด / เดือน (Period Label)
            </label>
            <input
              id="import-period-label"
              type="text"
              value={periodLabel}
              onChange={(e) => handlePeriodChange(e.target.value)}
              placeholder="2026-05"
              className="mt-2 w-full rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-sm text-stone-900 shadow-2xs focus:border-stone-500 focus:outline-none"
            />
            <p className="mt-1 text-xs text-stone-500">
              ใช้จัดกลุ่มชุดนำเข้า เช่น <code className="font-mono">2026-05</code>
            </p>
          </div>

          {/* File Picker Button */}
          <div className="flex flex-col justify-between lg:col-span-3">
            <span className="block text-sm font-medium text-stone-700">
              ไฟล์ .xlsx
            </span>
            <div className="mt-2">
              <button
                type="button"
                disabled={isParsing || isCommitting}
                onClick={() => void handlePickFileClick()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-stone-900 px-4 py-2.5 text-sm font-medium text-white shadow-xs transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isParsing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>กำลังอ่านไฟล์...</span>
                  </>
                ) : (
                  <>
                    <Upload className="h-4 w-4" />
                    <span>{preview ? 'เลือกไฟล์ .xlsx ใหม่' : 'เลือกไฟล์ .xlsx'}</span>
                  </>
                )}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx"
                onChange={(e) => void handleWebFileSelected(e)}
                className="hidden"
              />
            </div>
            <p className="mt-1 text-xs text-stone-500">
              {isTauriRuntime()
                ? 'เปิดหน้าต่างเลือกไฟล์บนเครื่อง'
                : 'โหมดเว็บ: เลือกไฟล์ .xlsx จากเครื่อง'}
            </p>
          </div>
        </div>

        {/* affects_stock toggle */}
        <div className="mt-4 rounded-lg border border-stone-200 bg-stone-50 px-4 py-3">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={affectsStock}
              onChange={(e) => handleAffectsStockChange(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-stone-300 text-stone-900 focus:ring-stone-600"
            />
            <div className="text-sm">
              <span className="font-medium text-stone-900">
                ตัดสต็อกอัตโนมัติจากยอดขายนี้
              </span>
              <span className="ml-1.5 text-stone-600">
                — ปิดไว้หากนำเข้าไฟล์ย้อนหลังเพื่อคำนวณต้นทุนอย่างเดียว
              </span>
            </div>
          </label>
        </div>
      </section>

      {/* Preview Panel */}
      {preview && (
        <section className="rounded-xl border border-stone-300 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-stone-200 pb-4">
            <div className="flex items-start gap-3">
              <div className="rounded-lg bg-stone-100 p-2.5 text-stone-700">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-stone-900">
                  2. ตรวจสอบตัวอย่างก่อนนำเข้า (Preview)
                </h2>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-stone-600">
                  <span className="font-medium text-stone-900">{preview.filename}</span>
                  <span>·</span>
                  <span className="rounded bg-stone-100 px-2 py-0.5 font-medium text-stone-800">
                    {preview.channel}
                  </span>
                  <span>งวด {preview.periodLabel || '-'}</span>
                  <span
                    className={`rounded px-2 py-0.5 font-medium ${
                      preview.affectsStock
                        ? 'bg-emerald-50 text-emerald-800'
                        : 'bg-amber-50 text-amber-800'
                    }`}
                  >
                    {preview.affectsStock ? 'ตัดสต็อกอัตโนมัติ' : 'คำนวณต้นทุนอย่างเดียว'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={isCommitting}
                onClick={() => setPreview(null)}
                className="rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={isCommitting || preview.resolvedLines.length === 0}
                onClick={() => void handleConfirmImport()}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isCommitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>กำลังบันทึกข้อมูล...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    <span>ยืนยันนำเข้าข้อมูล</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Key Preview Metrics */}
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-stone-200 bg-stone-50/60 p-3.5">
              <p className="text-xs font-medium text-stone-500">จำนวนรายการทั้งหมด</p>
              <p className="mt-1 text-xl font-semibold text-stone-900 tabular-nums">
                {formatNumber(preview.totalRows)} แถว
              </p>
              <p className="mt-1 text-xs text-stone-600 tabular-nums">
                ใช้งาน {formatNumber(preview.activeRows)} · ยกเลิกแล้ว{' '}
                {formatNumber(preview.cancelledRows)}
                {preview.skippedEmptyRows > 0
                  ? ` · ข้ามแถวว่าง ${formatNumber(preview.skippedEmptyRows)}`
                  : ''}
              </p>
            </div>

            <div className="rounded-lg border border-stone-200 bg-stone-50/60 p-3.5">
              <p className="text-xs font-medium text-stone-500">
                จำนวนขายสุทธิ (Net Units)
              </p>
              <p className="mt-1 text-xl font-semibold text-stone-900 tabular-nums">
                {formatNumber(preview.summary.net_units_sold)} ชิ้น
              </p>
              <p className="mt-1 text-xs text-stone-600">
                หักยอดยกเลิกแล้วและจำนวนที่ส่งคืน
              </p>
            </div>

            <div className="rounded-lg border border-stone-200 bg-stone-50/60 p-3.5">
              <p className="text-xs font-medium text-stone-500">ต้นทุนขายรวม (COGS)</p>
              <p className="mt-1 text-xl font-semibold text-stone-900 tabular-nums">
                ฿{formatCurrency(preview.summary.cogs)}
              </p>
              <p className="mt-1 text-xs text-stone-600 tabular-nums">
                {preview.summary.unresolved_cost_lines > 0
                  ? `ยังไม่ทราบต้นทุน ${formatNumber(preview.summary.unresolved_cost_lines)} รายการ`
                  : 'คำนวณต้นทุนครบทุกรายการ'}
              </p>
            </div>

            <div className="rounded-lg border border-stone-200 bg-stone-50/60 p-3.5">
              <p className="text-xs font-medium text-stone-500">
                ยอดขายประเมิน (Estimated Revenue)
              </p>
              <p className="mt-1 text-xl font-semibold text-stone-900 tabular-nums">
                ฿{formatCurrency(preview.summary.estimated_revenue)}
              </p>
              <p className="mt-1 text-xs text-stone-600">
                อ้างอิงจากราคาขายในแค็ตตาล็อก
              </p>
            </div>
          </div>

          {/* Warnings */}
          {preview.warnings.length > 0 && (
            <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-950">
              <p className="font-medium text-amber-900">ข้อสังเกตจากไฟล์</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs text-amber-900">
                {preview.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Needs Attention Preview Breakdown */}
          <div className="mt-4 rounded-lg border border-stone-200 bg-stone-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-stone-800">
                สรุปรายการที่จะเข้าคิวรอตรวจสอบ (Needs Attention)
              </h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums ${
                  preview.summary.attention_lines > 0
                    ? 'bg-amber-100 text-amber-900'
                    : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                {preview.summary.attention_lines > 0
                  ? `รอตรวจสอบ ${formatNumber(preview.summary.attention_lines)} รายการ`
                  : 'จับคู่สินค้าและสีครบทุกรายการ'}
              </span>
            </div>

            <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
              <div className="rounded-md border border-stone-200 bg-white px-3 py-2.5">
                <p className="text-xs text-stone-500">ไม่มีรหัสสินค้า (no_product_code)</p>
                <p className="mt-0.5 text-lg font-semibold text-stone-900 tabular-nums">
                  {formatNumber(preview.issueCounts.no_product_code)}
                </p>
              </div>
              <div className="rounded-md border border-stone-200 bg-white px-3 py-2.5">
                <p className="text-xs text-stone-500">
                  ยังไม่ผูกสินค้า / ยังไม่ตั้งต้นทุน (missing_product_or_cost)
                </p>
                <p className="mt-0.5 text-lg font-semibold text-stone-900 tabular-nums">
                  {formatNumber(preview.issueCounts.missing_product_or_cost)}
                </p>
              </div>
              <div className="rounded-md border border-stone-200 bg-white px-3 py-2.5">
                <p className="text-xs text-stone-500">
                  ยังไม่จับคู่สี (unmatched_color · ไม่บล็อก COGS)
                </p>
                <p className="mt-0.5 text-lg font-semibold text-stone-900 tabular-nums">
                  {formatNumber(preview.issueCounts.unmatched_color)}
                </p>
              </div>
            </div>

            {totalPreviewIssues > 0 && (
              <p className="mt-2.5 text-xs text-stone-600">
                หมายเหตุ: คุณสามารถกดยืนยันนำเข้าได้ทันที แล้วค่อยไปจับคู่สินค้า/ตั้งต้นทุน/จับคู่สีในหน้า{' '}
                <span className="font-medium text-stone-800">รายการรอตรวจสอบ</span>
              </p>
            )}
          </div>
        </section>
      )}

      {/* Import Batch History Table */}
      <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-xs">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-stone-600" />
            <h2 className="text-base font-semibold text-stone-900">
              ประวัตินำเข้าข้อมูล (Import Batch History)
            </h2>
          </div>
          <span className="text-xs text-stone-500 tabular-nums">
            ทั้งหมด {formatNumber(batches.length)} ชุด
          </span>
        </div>

        {isLoadingBatches ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-stone-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>กำลังโหลดประวัตินำเข้า...</span>
          </div>
        ) : batches.length === 0 ? (
          <div className="mt-4 rounded-lg border border-dashed border-stone-200 py-10 text-center text-sm text-stone-500">
            ยังไม่มีประวัตินำเข้าไฟล์คำสั่งซื้อ
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-stone-200 text-xs font-medium text-stone-500">
                  <th className="py-2.5 pr-3">ID</th>
                  <th className="px-3 py-2.5">ช่องทาง</th>
                  <th className="px-3 py-2.5">งวด</th>
                  <th className="px-3 py-2.5">ชื่อไฟล์</th>
                  <th className="px-3 py-2.5">โหมดสต็อก</th>
                  <th className="px-3 py-2.5 text-right">จำนวนแถว</th>
                  <th className="px-3 py-2.5">เวลานำเข้า</th>
                  <th className="py-2.5 pl-3 text-right">ย้อนกลับ / ลบ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {batches.map((batch) => {
                  const isConfirming = confirmDeleteBatchId === batch.id;
                  const isDeleting = deletingBatchId === batch.id;

                  return (
                    <tr key={batch.id} className="hover:bg-stone-50/70">
                      <td className="py-3 pr-3 font-mono text-xs text-stone-500 tabular-nums">
                        #{batch.id}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${
                            batch.channel === 'Shopee'
                              ? 'bg-orange-50 text-orange-800'
                              : 'bg-stone-900 text-white'
                          }`}
                        >
                          {batch.channel}
                        </span>
                      </td>
                      <td className="px-3 py-3 font-medium text-stone-800 tabular-nums">
                        {batch.period_label}
                      </td>
                      <td className="max-w-[240px] truncate px-3 py-3 text-stone-700" title={batch.filename ?? undefined}>
                        {batch.filename || '-'}
                      </td>
                      <td className="px-3 py-3">
                        {batch.affects_stock === 1 ? (
                          <span className="inline-flex rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                            ตัดสต็อก
                          </span>
                        ) : (
                          <span className="inline-flex rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-700">
                            คำนวณต้นทุนอย่างเดียว
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right font-medium text-stone-900 tabular-nums">
                        {formatNumber(batch.row_count)}
                      </td>
                      <td className="px-3 py-3 text-xs text-stone-600 tabular-nums">
                        {formatTimestamp(batch.imported_at)}
                      </td>
                      <td className="py-3 pl-3 text-right">
                        {isConfirming ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="text-xs text-rose-700">ยืนยันลบ?</span>
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => void handleConfirmRollback(batch)}
                              className="inline-flex items-center gap-1 rounded bg-rose-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                            >
                              {isDeleting && <Loader2 className="h-3 w-3 animate-spin" />}
                              <span>ยืนยัน</span>
                            </button>
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => setConfirmDeleteBatchId(null)}
                              className="rounded border border-stone-300 bg-white px-2 py-1 text-xs text-stone-700 hover:bg-stone-50"
                            >
                              ยกเลิก
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteBatchId(batch.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>ลบชุดนี้</span>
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
      </section>
    </div>
  );
}
