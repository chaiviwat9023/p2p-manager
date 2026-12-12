import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileSpreadsheet,
  History,
  Layers,
  Loader2,
  PackageCheck,
  Trash2,
  TrendingUp,
  Upload,
  User,
  Wallet,
} from 'lucide-react';
import type { MarketplaceChannel } from '../../core/types';
import {
  listImportBatches,
  type ImportBatchRow,
} from '../../api/client';
import {
  MAX_IMPORT_LINES,
  commitMarketplaceImport,
  listNeedsAttentionLines,
  previewMarketplaceImport,
  readXlsxFile,
  rollbackImportBatch,
  type ImportPreviewReport,
} from '../../services';
import {
  Badge,
  Card,
  EmptyState,
  MetricCard,
  PageHeader,
} from '../components';
import { useLiveRefresh } from '../hooks/useLiveRefresh';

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
  const [isDragOver, setIsDragOver] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadBatches = useCallback(async (silent = false) => {
    if (!silent) {
      setIsLoadingBatches(true);
    }
    try {
      const rows = await listImportBatches();
      setBatches(rows);
    } catch (err) {
      if (!silent) {
        setErrorMsg(
          err instanceof Error
            ? `ไม่สามารถโหลดประวัตินำเข้าได้: ${err.message}`
            : 'ไม่สามารถโหลดประวัตินำเข้าได้',
        );
      }
    } finally {
      if (!silent) {
        setIsLoadingBatches(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  const handleSilentRefresh = useCallback(() => {
    return loadBatches(true);
  }, [loadBatches]);

  useLiveRefresh({
    onRefresh: handleSilentRefresh,
    isPaused:
      isParsing ||
      isCommitting ||
      preview !== null ||
      confirmDeleteBatchId !== null ||
      deletingBatchId !== null,
  });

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

  const handleSelectedFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      setErrorMsg('รองรับเฉพาะไฟล์สกุล .xlsx เท่านั้น กรุณาเลือกไฟล์รายงานคำสั่งซื้อ (.xlsx)');
      return;
    }

    try {
      const picked = await readXlsxFile(file);
      await runPreviewFromBuffer(picked.filename, picked.buffer);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? `ไม่สามารถอ่านไฟล์ได้: ${err.message}` : 'ไม่สามารถอ่านไฟล์ได้',
      );
    }
  };

  const handlePickFileClick = () => {
    setErrorMsg(null);
    fileInputRef.current?.click();
  };

  const handleWebFileSelected = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await handleSelectedFile(file);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!isParsing && !isCommitting) {
      setIsDragOver(true);
    }
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragOver(false);
    if (isParsing || isCommitting) return;
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    await handleSelectedFile(file);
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

      let unresolvedCount = result.unresolvedCount;
      try {
        const attentionLines = await listNeedsAttentionLines();
        unresolvedCount = attentionLines.length;
      } catch {
        // Fall back to server commit unresolvedCount if follow-up query fails.
      }

      setCommitResult({
        batchId: result.batchId,
        channel: payload.channel,
        periodLabel: payload.periodLabel,
        filename: payload.filename,
        affectsStock: payload.affectsStock,
        rowCount: payload.rawLines.length,
        insertedCount: result.insertedCount,
        updatedCount: result.updatedCount,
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
    ? preview.issueCounts.unmatched_sku + preview.issueCounts.missing_cost
    : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Marketplace Import"
        title="นำเข้าไฟล์ยอดขาย Shopee / TikTok"
        subtitle="อัปโหลดไฟล์คำสั่งซื้อ (.xlsx) เพื่อจับคู่รหัส Stock SKU คำนวณต้นทุน COGS และตัดสต็อกอัตโนมัติ (นำเข้าซ้ำได้โดยไม่เกิดยอดซ้ำ)"
        badge={
          <Badge variant="success" dot>
            2-Step Safe Import
          </Badge>
        }
      />

      {/* Error / Status Alerts */}
      {errorMsg && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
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

      {/* Commit Result Banner */}
      {commitResult && (
        <Card className="border-emerald-200 bg-emerald-50/25">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-slate-900">
                    นำเข้าข้อมูลสำเร็จ
                  </h2>
                  <Badge variant="success">Batch #{commitResult.batchId}</Badge>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  {commitResult.channel} · งวด{' '}
                  <span className="font-semibold text-slate-800">{commitResult.periodLabel}</span> ·{' '}
                  <span className="font-medium text-slate-800">{commitResult.filename}</span> ·{' '}
                  {commitResult.affectsStock ? 'ตัดสต็อกอัตโนมัติ' : 'คำนวณต้นทุนอย่างเดียว'}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2 text-xs tabular-nums">
                  <Badge variant="success" size="md">
                    เพิ่มใหม่ {formatNumber(commitResult.insertedCount)} รายการ
                  </Badge>
                  <Badge variant="info" size="md">
                    อัปเดตเดิม {formatNumber(commitResult.updatedCount)} รายการ
                  </Badge>
                  <Badge variant="neutral" size="md">
                    รวมทั้งหมด {formatNumber(commitResult.rowCount)} รายการ
                  </Badge>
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
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </Card>
      )}

      {/* Step 1: Select Channel & File */}
      <Card
        title="ขั้นตอนที่ 1: เลือกช่องทางและไฟล์รายงานคำสั่งซื้อ"
        subtitle="จับคู่แบบตรงมาตรฐานกับ Stock SKU และกฎ SKU Alias ก่อนยืนยันบันทึกลงฐานข้อมูล"
        headerBadge={
          <Badge variant={preview ? 'success' : 'neutral'}>
            {preview ? 'อ่านไฟล์แล้ว' : 'รอเลือกไฟล์'}
          </Badge>
        }
      >
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Channel Selector */}
          <div className="lg:col-span-6">
            <label className="block text-xs font-semibold text-slate-700">
              ช่องทางการขาย (Channel)
            </label>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleChannelChange('Shopee')}
                className={`rounded-xl border p-3.5 text-left transition ${
                  channel === 'Shopee'
                    ? 'border-orange-500 bg-orange-50/60 ring-1 ring-orange-500/80'
                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">Shopee</span>
                  <span className="rounded-md bg-orange-100 px-2 py-0.5 font-mono text-[11px] font-medium text-orange-800">
                    orders
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                  ไฟล์ .xlsx ชีต <code className="font-mono text-slate-800">orders</code> (หัวตารางภาษาไทย แถว 1)
                </p>
              </button>

              <button
                type="button"
                onClick={() => handleChannelChange('TikTok')}
                className={`rounded-xl border p-3.5 text-left transition ${
                  channel === 'TikTok'
                    ? 'border-slate-900 bg-slate-100/80 ring-1 ring-slate-900'
                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">TikTok</span>
                  <span className="rounded-md bg-slate-200 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-800">
                    OrderSKUList
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                  ไฟล์ .xlsx ชีต <code className="font-mono text-slate-800">OrderSKUList</code> (ข้ามแถวที่ 2 อัตโนมัติ)
                </p>
              </button>
            </div>
          </div>

          {/* Period Label */}
          <div className="lg:col-span-3">
            <label
              htmlFor="import-period-label"
              className="block text-xs font-semibold text-slate-700"
            >
              งวด / เดือน (Period Label)
            </label>
            <input
              id="import-period-label"
              type="text"
              value={periodLabel}
              onChange={(e) => handlePeriodChange(e.target.value)}
              placeholder="2026-05"
              className="wb-input mt-2 tabular-nums"
            />
            <p className="mt-1.5 text-xs text-slate-500">
              ใช้จัดกลุ่มชุดนำเข้า เช่น <code className="font-mono text-slate-700">2026-05</code>
            </p>
          </div>

          {/* File Picker & Dropzone */}
          <div className="flex flex-col justify-between lg:col-span-3">
            <span className="block text-xs font-semibold text-slate-700">
              ไฟล์รายงานคำสั่งซื้อ (.xlsx)
            </span>
            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={(e) => void handleDrop(e)}
              className={`mt-2 rounded-xl border-2 border-dashed p-3 text-center transition ${
                isDragOver
                  ? 'border-emerald-500 bg-emerald-50/70'
                  : 'border-slate-300 bg-slate-50/60 hover:border-slate-400'
              }`}
            >
              <button
                type="button"
                disabled={isParsing || isCommitting}
                onClick={handlePickFileClick}
                className="wb-btn-primary w-full py-2"
              >
                {isParsing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>กำลังอ่านไฟล์...</span>
                  </>
                ) : (
                  <>
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    <span>{preview ? 'เลือกไฟล์ .xlsx ใหม่' : 'เลือกไฟล์ .xlsx'}</span>
                  </>
                )}
              </button>
              <p className="mt-1.5 text-[11px] text-slate-500">
                หรือลากไฟล์ .xlsx มาวางที่นี่ (สูงสุด {formatNumber(MAX_IMPORT_LINES)} แถว/ไฟล์ · ประมวลผลในเบราว์เซอร์)
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx"
                onChange={(e) => void handleWebFileSelected(e)}
                className="hidden"
              />
            </div>
          </div>
        </div>

        {/* affects_stock toggle */}
        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50/80 px-4 py-3">
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={affectsStock}
              onChange={(e) => handleAffectsStockChange(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-600"
            />
            <div className="text-sm">
              <span className="font-medium text-slate-900">
                ตัดสต็อกอัตโนมัติจากยอดขายนี้
              </span>
              <span className="ml-1.5 text-slate-600">
                — ปิดไว้หากนำเข้าไฟล์ย้อนหลังเพื่อคำนวณต้นทุนอย่างเดียว
              </span>
            </div>
          </label>
        </div>
      </Card>

      {/* Step 2: Preview & Confirm */}
      {preview && (
        <Card
          className="border-slate-300"
          title="ขั้นตอนที่ 2: ตรวจสอบตัวอย่างก่อนนำเข้า (Preview)"
          subtitle={`${preview.filename} · ${preview.channel} · งวด ${preview.periodLabel || '-'}`}
          headerBadge={
            <Badge variant={preview.affectsStock ? 'success' : 'warning'} dot>
              {preview.affectsStock ? 'ตัดสต็อกอัตโนมัติ' : 'คำนวณต้นทุนอย่างเดียว'}
            </Badge>
          }
          actions={
            <>
              <button
                type="button"
                disabled={isCommitting}
                onClick={() => setPreview(null)}
                className="wb-btn-secondary"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={isCommitting || preview.resolvedLines.length === 0}
                onClick={() => void handleConfirmImport()}
                className="wb-btn-accent"
              >
                {isCommitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>กำลังบันทึกข้อมูล...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>ยืนยันนำเข้าข้อมูล</span>
                  </>
                )}
              </button>
            </>
          }
        >
          {/* Key Preview Metrics */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              label="จำนวนรายการทั้งหมด"
              value={`${formatNumber(preview.totalRows)} แถว`}
              subtitle={`ใช้งาน ${formatNumber(preview.activeRows)} · ยกเลิกแล้ว ${formatNumber(preview.cancelledRows)}${
                preview.skippedEmptyRows > 0
                  ? ` · ข้ามแถวว่าง ${formatNumber(preview.skippedEmptyRows)}`
                  : ''
              }`}
              icon={<FileSpreadsheet className="h-4 w-4" />}
            />

            <MetricCard
              label="จำนวนขายสุทธิ (Net Units)"
              value={`${formatNumber(preview.summary.net_units_sold)} ชิ้น`}
              subtitle="หักยอดยกเลิกแล้วและจำนวนที่ส่งคืน"
              icon={<PackageCheck className="h-4 w-4" />}
              tone="accent"
            />

            <MetricCard
              label="ต้นทุนขายรวม (COGS)"
              value={`฿${formatCurrency(preview.summary.cogs)}`}
              subtitle={
                preview.summary.unresolved_cost_lines > 0
                  ? `ยังไม่ทราบต้นทุน ${formatNumber(preview.summary.unresolved_cost_lines)} รายการ`
                  : 'คำนวณต้นทุนครบทุกรายการ'
              }
              icon={<Wallet className="h-4 w-4" />}
              tone={preview.summary.unresolved_cost_lines > 0 ? 'warning' : 'default'}
            />

            <MetricCard
              label="ยอดขายประเมิน (Estimated Revenue)"
              value={`฿${formatCurrency(preview.summary.estimated_revenue)}`}
              subtitle="อ้างอิงจากราคาขายในแค็ตตาล็อก"
              icon={<TrendingUp className="h-4 w-4" />}
            />
          </div>

          {/* Warnings */}
          {preview.warnings.length > 0 && (
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-sm text-amber-950">
              <p className="font-semibold text-amber-900">ข้อสังเกตจากไฟล์</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs text-amber-900">
                {preview.warnings.map((w, idx) => (
                  <li key={idx}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Needs Attention Preview Breakdown (v2: 2 orthogonal issue types only) */}
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/75 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-slate-600" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-slate-900">
                  สรุปรายการที่จะเข้าคิวรอตรวจสอบ (Needs Attention)
                </h3>
              </div>
              <Badge
                variant={preview.summary.attention_lines > 0 ? 'warning' : 'success'}
                dot
              >
                {preview.summary.attention_lines > 0
                  ? `รอตรวจสอบ ${formatNumber(preview.summary.attention_lines)} รายการ`
                  : 'จับคู่ SKU และต้นทุนครบทุกรายการ'}
              </Badge>
            </div>

            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div
                className={`rounded-lg border px-4 py-3 ${
                  preview.issueCounts.unmatched_sku > 0
                    ? 'border-amber-200 bg-white'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-700">
                    SKU ไม่ตรงมาตรฐาน
                  </p>
                  <Badge
                    variant={preview.issueCounts.unmatched_sku > 0 ? 'warning' : 'neutral'}
                  >
                    unmatched_sku
                  </Badge>
                </div>
                <p className="mt-1.5 text-2xl font-semibold text-slate-900 tabular-nums">
                  {formatNumber(preview.issueCounts.unmatched_sku)}
                  <span className="ml-1.5 text-xs font-normal text-slate-500">รายการ</span>
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Seller SKU ยังไม่ตรงกับ Stock SKU หรือกฎ SKU Alias ที่จำไว้
                </p>
              </div>

              <div
                className={`rounded-lg border px-4 py-3 ${
                  preview.issueCounts.missing_cost > 0
                    ? 'border-rose-200 bg-white'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-700">
                    ยังไม่ตั้งต้นทุน
                  </p>
                  <Badge
                    variant={preview.issueCounts.missing_cost > 0 ? 'danger' : 'neutral'}
                  >
                    missing_cost
                  </Badge>
                </div>
                <p className="mt-1.5 text-2xl font-semibold text-slate-900 tabular-nums">
                  {formatNumber(preview.issueCounts.missing_cost)}
                  <span className="ml-1.5 text-xs font-normal text-slate-500">รายการ</span>
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  จับคู่ Stock SKU ได้แล้ว แต่สินค้าแม่ยังไม่ได้ระบุต้นทุนต่อตัว (Unit Cost)
                </p>
              </div>
            </div>

            {totalPreviewIssues > 0 && (
              <p className="mt-3 text-xs text-slate-600">
                หมายเหตุ: คุณสามารถกดยืนยันนำเข้าได้ทันที แล้วค่อยไปจับคู่ Stock SKU หรือตั้งต้นทุนในหน้า{' '}
                <span className="font-semibold text-slate-800">รายการรอตรวจสอบ</span>
              </p>
            )}
          </div>
        </Card>
      )}

      {/* Import Batch History */}
      <Card
        title="ประวัตินำเข้าข้อมูล (Import Batch History)"
        subtitle="บันทึกชุดไฟล์ที่นำเข้าแล้ว สามารถย้อนกลับ (ลบชุดนำเข้า) ได้หากนำเข้าผิดไฟล์"
        headerBadge={
          <Badge variant="neutral">
            ทั้งหมด {formatNumber(batches.length)} ชุด
          </Badge>
        }
        padding="none"
      >
        {isLoadingBatches ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>กำลังโหลดประวัตินำเข้า...</span>
          </div>
        ) : batches.length === 0 ? (
          <div className="p-5">
            <EmptyState
              icon={<History className="h-5 w-5" />}
              title="ยังไม่มีประวัตินำเข้าไฟล์คำสั่งซื้อ"
              description="เลือกช่องทาง Shopee หรือ TikTok ด้านบน แล้วเลือกไฟล์ .xlsx เพื่อเริ่มนำเข้าข้อมูลยอดขาย"
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr>
                  <th className="wb-th">ID</th>
                  <th className="wb-th">ช่องทาง</th>
                  <th className="wb-th">งวด</th>
                  <th className="wb-th">ชื่อไฟล์</th>
                  <th className="wb-th">โหมดสต็อก</th>
                  <th className="wb-th text-right">จำนวนแถว</th>
                  <th className="wb-th">ผู้นำเข้า</th>
                  <th className="wb-th">เวลานำเข้า</th>
                  <th className="wb-th text-right">ย้อนกลับ / ลบ</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => {
                  const isConfirming = confirmDeleteBatchId === batch.id;
                  const isDeleting = deletingBatchId === batch.id;

                  return (
                    <tr key={batch.id} className="transition-colors hover:bg-slate-50/80">
                      <td className="wb-td font-mono text-xs text-slate-500 tabular-nums">
                        #{batch.id}
                      </td>
                      <td className="wb-td">
                        <span
                          className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${
                            batch.channel === 'Shopee'
                              ? 'bg-orange-50 text-orange-800 border border-orange-200/80'
                              : 'bg-slate-900 text-white'
                          }`}
                        >
                          {batch.channel}
                        </span>
                      </td>
                      <td className="wb-td font-medium text-slate-800 tabular-nums">
                        {batch.period_label}
                      </td>
                      <td
                        className="wb-td max-w-[260px] truncate text-slate-700"
                        title={batch.filename ?? undefined}
                      >
                        {batch.filename || '-'}
                      </td>
                      <td className="wb-td">
                        {batch.affects_stock === 1 ? (
                          <Badge variant="success" dot>
                            ตัดสต็อก
                          </Badge>
                        ) : (
                          <Badge variant="neutral">
                            คำนวณต้นทุนอย่างเดียว
                          </Badge>
                        )}
                      </td>
                      <td className="wb-td text-right font-medium text-slate-900 tabular-nums">
                        {formatNumber(batch.row_count)}
                      </td>
                      <td className="wb-td text-xs text-slate-700">
                        <span className="inline-flex items-center gap-1.5">
                          <User className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                          <span>
                            {batch.created_by_name ??
                              (batch.created_by != null ? `#${batch.created_by}` : '-')}
                          </span>
                        </span>
                      </td>
                      <td className="wb-td text-xs text-slate-600 tabular-nums">
                        {formatTimestamp(batch.imported_at)}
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
                              onClick={() => void handleConfirmRollback(batch)}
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
                              onClick={() => setConfirmDeleteBatchId(null)}
                              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              ยกเลิก
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteBatchId(batch.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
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
      </Card>
    </div>
  );
}
