import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Plus,
  RotateCcw,
  Store,
  Trash2,
} from 'lucide-react';
import {
  addChannel,
  deleteChannel,
  listChannels,
  type BackupResult,
  type RestoreResult,
} from '../../db';
import { pickAndExportBackup, pickAndRestoreBackup } from '../../services';
import {
  Badge,
  Card,
  EmptyState,
  PageHeader,
  getErrorMessage,
} from '../components';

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

export function SettingsBackupPage({ onRestored }: SettingsBackupPageProps) {
  // Backup & Restore state
  const [backupBusy, setBackupBusy] = useState<boolean>(false);
  const [restoreBusy, setRestoreBusy] = useState<boolean>(false);
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState<boolean>(false);
  const [lastBackup, setLastBackup] = useState<BackupResult | null>(null);
  const [lastRestore, setLastRestore] = useState<RestoreResult | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  // Sales Channels state
  const [channels, setChannels] = useState<string[]>([]);
  const [channelsLoading, setChannelsLoading] = useState<boolean>(true);
  const [newChannel, setNewChannel] = useState<string>('');
  const [channelBusy, setChannelBusy] = useState<boolean>(false);
  const [deletingChannel, setDeletingChannel] = useState<string | null>(null);
  const [channelError, setChannelError] = useState<string | null>(null);

  const loadChannels = useCallback(async () => {
    setChannelsLoading(true);
    setChannelError(null);
    try {
      const list = await listChannels();
      setChannels(list);
    } catch (err) {
      setChannelError(getErrorMessage(err));
    } finally {
      setChannelsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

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
      setBackupError(getErrorMessage(err));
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
        await loadChannels();
        onRestored?.();
      }
    } catch (err) {
      setBackupError(getErrorMessage(err));
    } finally {
      setRestoreBusy(false);
    }
  };

  // --- Channel Handlers ---
  const handleAddChannel = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newChannel.trim();
    if (!trimmed) {
      setChannelError('กรุณาระบุชื่อช่องทางขาย (Channel) ก่อนบันทึก');
      return;
    }
    setChannelBusy(true);
    setChannelError(null);
    try {
      await addChannel(trimmed);
      setNewChannel('');
      setChannels(await listChannels());
    } catch (err) {
      setChannelError(getErrorMessage(err));
    } finally {
      setChannelBusy(false);
    }
  };

  const handleDeleteChannel = async (name: string) => {
    setDeletingChannel(name);
    setChannelError(null);
    try {
      await deleteChannel(name);
      setChannels(await listChannels());
    } catch (err) {
      setChannelError(getErrorMessage(err));
    } finally {
      setDeletingChannel(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="System & Data Safety"
        title="ตั้งค่าและสำรองข้อมูล"
        subtitle="สำรองและกู้คืนฐานข้อมูลพร้อมรูปภาพทั้งหมด (.zip) และจัดการช่องทางขาย (Sales Channels)"
      />

      {/* Section 1: Backup & Restore (.zip) */}
      <Card
        title="สำรองและกู้คืนข้อมูล (.zip Backup & Restore)"
        subtitle="ไฟล์สำรองจะรวมฐานข้อมูล SQLite และรูปภาพสินค้าทั้งหมดในโฟลเดอร์ images/ ไว้ในไฟล์ .zip เดียว"
      >
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void handleExportBackup()}
            disabled={backupBusy || restoreBusy}
            className="wb-btn-primary"
          >
            <Archive className="h-4 w-4" />
            {backupBusy ? 'กำลังสร้างไฟล์สำรอง...' : 'สำรองข้อมูล (.zip)'}
          </button>

          <button
            type="button"
            onClick={() => setConfirmRestoreOpen(true)}
            disabled={backupBusy || restoreBusy}
            className="inline-flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-2 text-sm font-medium text-rose-800 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
            {restoreBusy ? 'กำลังกู้คืนข้อมูล...' : 'กู้คืนข้อมูลจาก (.zip)'}
          </button>
        </div>

        {/* Explicit Restore Safety Confirmation */}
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
                    className="wb-btn-danger"
                  >
                    ยืนยันเลือกไฟล์และกู้คืนข้อมูล
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRestoreOpen(false)}
                    className="wb-btn-secondary"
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
                <dt className="inline font-medium text-emerald-800">
                  ตำแหน่งไฟล์:{' '}
                </dt>
                <dd className="inline font-mono break-all text-emerald-950">
                  {lastBackup.dest_zip_path}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">
                  จำนวนรูปภาพ:{' '}
                </dt>
                <dd className="tabular-nums inline">
                  {lastBackup.image_count.toLocaleString('th-TH')} ไฟล์
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">
                  เวลาที่สำรอง:{' '}
                </dt>
                <dd className="inline">
                  {formatTimestamp(lastBackup.manifest.exported_at)}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">
                  Schema Version:{' '}
                </dt>
                <dd className="tabular-nums inline">
                  v{lastBackup.manifest.schema_version}
                </dd>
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
                <dt className="inline font-medium text-emerald-800">
                  รูปภาพที่กู้คืน:{' '}
                </dt>
                <dd className="tabular-nums inline">
                  {lastRestore.restored_image_count.toLocaleString('th-TH')} ไฟล์
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">
                  เวลาของไฟล์สำรอง:{' '}
                </dt>
                <dd className="inline">
                  {formatTimestamp(lastRestore.manifest.exported_at)}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">
                  Schema Version:{' '}
                </dt>
                <dd className="tabular-nums inline">
                  v{lastRestore.manifest.schema_version}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </Card>

      {/* Section 2: Sales Channels */}
      <Card
        title="ช่องทางขาย (Sales Channels)"
        subtitle="จัดการช่องทางขายสำหรับบันทึกยอดขายตรงและกรองรายงาน (ลบได้เฉพาะช่องทางที่ยังไม่ถูกใช้งาน)"
        headerBadge={
          <Badge variant="neutral">
            <Store className="h-3 w-3" />
            <span className="tabular-nums">{channels.length}</span> ช่องทาง
          </Badge>
        }
      >
        {channelError && (
          <div className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{channelError}</span>
          </div>
        )}

        <form
          onSubmit={(e) => void handleAddChannel(e)}
          className="flex flex-wrap gap-2 sm:max-w-md"
        >
          <input
            type="text"
            value={newChannel}
            onChange={(e) => setNewChannel(e.target.value)}
            placeholder="เพิ่มช่องทางขาย เช่น Lazada, Line, หน้าร้าน..."
            className="wb-input min-w-0 flex-1"
          />
          <button
            type="submit"
            disabled={channelBusy}
            className="wb-btn-primary shrink-0"
          >
            <Plus className="h-4 w-4" />
            เพิ่มช่องทาง
          </button>
        </form>

        <div className="mt-5">
          {channelsLoading ? (
            <div className="py-6 text-center text-sm text-slate-500">
              กำลังโหลดรายการช่องทางขาย...
            </div>
          ) : channels.length === 0 ? (
            <EmptyState
              icon={<Store className="h-5 w-5" />}
              title="ยังไม่มีช่องทางขาย"
              description="เพิ่มช่องทางขายด้านบนเพื่อใช้ในการบันทึกยอดขายและสรุปภาพรวม"
            />
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {channels.map((ch) => {
                const isDeleting = deletingChannel === ch;
                return (
                  <div
                    key={ch}
                    className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 transition-colors hover:border-slate-300 hover:bg-white"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Store className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="truncate text-sm font-medium text-slate-900">
                        {ch}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteChannel(ch)}
                      disabled={isDeleting || channelBusy}
                      aria-label={`ลบช่องทาง ${ch}`}
                      title="ลบช่องทาง (ลบได้เฉพาะช่องทางที่ยังไม่ถูกใช้งาน)"
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{isDeleting ? 'กำลังลบ...' : 'ลบ'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
