import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  Plus,
  ShieldCheck,
  Store,
  Trash2,
  Users,
} from 'lucide-react';
import {
  createChannel,
  deleteChannel,
  isApiClientError,
  listChannels,
  listUsers,
  type UserRecord,
} from '../../api/client';
import { exportJsonBackup, type ExportJsonBackupResult } from '../../services';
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

function formatReferenceError(err: unknown, entityLabel: string): string {
  if (isApiClientError(err) && err.code === 'IN_USE') {
    return `ไม่สามารถลบ${entityLabel}นี้ได้ เนื่องจากกำลังถูกใช้งานอยู่ในข้อมูลสินค้า สต็อก หรือยอดขาย`;
  }
  return getErrorMessage(err);
}

interface ReferenceSectionProps {
  items: string[];
  loading: boolean;
  entityLabel: string;
  placeholder: string;
  addButtonLabel: string;
  emptyTitle: string;
  emptyDescription: string;
  icon: ReactNode;
  onAdd: (name: string) => Promise<void>;
  onDelete: (name: string) => Promise<void>;
}

function ReferenceSection({
  items,
  loading,
  entityLabel,
  placeholder,
  addButtonLabel,
  emptyTitle,
  emptyDescription,
  icon,
  onAdd,
  onDelete,
}: ReferenceSectionProps) {
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [deletingName, setDeletingName] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setErrorMsg(`กรุณาระบุชื่อ${entityLabel}ก่อนบันทึก`);
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await onAdd(trimmed);
      setNewName('');
    } catch (err) {
      setErrorMsg(formatReferenceError(err, entityLabel));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (name: string) => {
    setDeletingName(name);
    setErrorMsg(null);
    try {
      await onDelete(name);
    } catch (err) {
      setErrorMsg(formatReferenceError(err, entityLabel));
    } finally {
      setDeletingName(null);
    }
  };

  return (
    <div className="space-y-4">
      {errorMsg && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800"
        >
          <div className="flex items-start gap-2">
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

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-wrap gap-2 sm:max-w-md"
      >
        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder={placeholder}
          className="wb-input min-w-0 flex-1"
        />
        <button
          type="submit"
          disabled={busy}
          className="wb-btn-primary shrink-0"
        >
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Plus className="h-4 w-4" aria-hidden="true" />
          )}
          <span>{addButtonLabel}</span>
        </button>
      </form>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-6 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>กำลังโหลดรายการ{entityLabel}...</span>
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={icon}
          title={emptyTitle}
          description={emptyDescription}
        />
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => {
            const isDeleting = deletingName === item;
            return (
              <div
                key={item}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 transition-colors hover:border-slate-300 hover:bg-white"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 text-slate-400" aria-hidden="true">
                    {icon}
                  </span>
                  <span className="truncate text-sm font-medium text-slate-900">
                    {item}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDelete(item)}
                  disabled={isDeleting || busy}
                  aria-label={`ลบ${entityLabel} ${item}`}
                  title={`ลบ${entityLabel} (ลบได้เฉพาะรายการที่ยังไม่ถูกใช้งาน)`}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{isDeleting ? 'กำลังลบ...' : 'ลบ'}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function SettingsBackupPage(_props: SettingsBackupPageProps) {
  // JSON Export state
  const [exportBusy, setExportBusy] = useState<boolean>(false);
  const [lastExport, setLastExport] = useState<ExportJsonBackupResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Active Team state
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [usersLoading, setUsersLoading] = useState<boolean>(true);
  const [usersError, setUsersError] = useState<string | null>(null);

  // Channels state (patterns & colors live in CatalogPage -> attributes)
  const [channels, setChannels] = useState<string[]>([]);
  const [refLoading, setRefLoading] = useState<boolean>(true);
  const [refLoadError, setRefLoadError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setUsersLoading(true);
    setRefLoading(true);
    setUsersError(null);
    setRefLoadError(null);

    const [usersResult, channelsResult] = await Promise.allSettled([
      listUsers(),
      listChannels(),
    ]);

    if (usersResult.status === 'fulfilled') {
      setUsers(usersResult.value);
    } else {
      setUsersError(getErrorMessage(usersResult.reason));
    }
    setUsersLoading(false);

    if (channelsResult.status === 'fulfilled') {
      setChannels(channelsResult.value);
    } else {
      setRefLoadError(getErrorMessage(channelsResult.reason));
    }
    setRefLoading(false);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleExportJson = async () => {
    setExportBusy(true);
    setExportError(null);
    try {
      const result = await exportJsonBackup();
      setLastExport(result);
    } catch (err) {
      setExportError(getErrorMessage(err));
    } finally {
      setExportBusy(false);
    }
  };

  const handleAddChannel = async (name: string) => {
    await createChannel(name);
    setChannels(await listChannels());
  };

  const handleDeleteChannel = async (name: string) => {
    await deleteChannel(name);
    setChannels(await listChannels());
  };

  const activeUserCount = users.filter((u) => u.status === 'active').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="ตั้งค่า ส่งออกข้อมูล และทีมงาน"
        subtitle="ส่งออกข้อมูลฐานข้อมูลเป็นไฟล์ JSON ตรวจสอบรายชื่อทีมงาน และจัดการช่องทางขาย"
      />

      {/* Section 1: JSON Backup Export */}
      <Card
        title="ส่งออกข้อมูลสำรองเป็น JSON"
        subtitle="ดาวน์โหลดข้อมูลทั้งหมดในระบบ ทั้งสินค้า รหัส SKU รายการสต็อก ยอดขาย กฎจับคู่ และรายชื่อทีมงานเป็นไฟล์ JSON เดียว"
      >
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void handleExportJson()}
            disabled={exportBusy}
            className="wb-btn-primary"
          >
            {exportBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{exportBusy ? 'กำลังส่งออกข้อมูล...' : 'ส่งออกไฟล์ JSON'}</span>
          </button>
          <span className="text-xs text-slate-500">
            กู้คืนข้อมูลย้อนหลังระดับฐานข้อมูลได้สูงสุด 30 วันผ่าน Cloudflare D1 Time Travel
          </span>
        </div>

        {exportError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
            <span>เกิดข้อผิดพลาดในการส่งออกข้อมูล: {exportError}</span>
          </div>
        )}

        {lastExport && (
          <div
            role="status"
            className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900"
          >
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              <span>ส่งออกข้อมูลเรียบร้อยแล้ว</span>
            </div>
            <dl className="mt-2 grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-3">
              <div className="sm:col-span-3">
                <dt className="inline font-medium text-emerald-800">ชื่อไฟล์: </dt>
                <dd className="inline font-mono break-all text-emerald-950">
                  {lastExport.filename}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">เวลาที่ส่งออก: </dt>
                <dd className="inline">{formatTimestamp(lastExport.snapshot.exported_at)}</dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">Schema Version: </dt>
                <dd className="inline tabular-nums">
                  v{lastExport.snapshot.schema_version}
                </dd>
              </div>
              <div>
                <dt className="inline font-medium text-emerald-800">ข้อมูลหลัก: </dt>
                <dd className="inline tabular-nums">
                  {lastExport.snapshot.tables.products.length.toLocaleString('th-TH')} สินค้า ·{' '}
                  {lastExport.snapshot.tables.stock_skus.length.toLocaleString('th-TH')} SKU ·{' '}
                  {lastExport.snapshot.tables.sale_lines.length.toLocaleString('th-TH')} ยอดขาย
                </dd>
              </div>
            </dl>
          </div>
        )}
      </Card>

      {/* Section 2: Active Team */}
      <Card
        title="รายชื่อทีมงานในระบบ"
        subtitle="บัญชีผู้ใช้งานที่ได้รับสิทธิ์เข้าถึงและบันทึกประวัติผู้ทำรายการ"
        headerBadge={
          <Badge variant="success" dot>
            ใช้งานอยู่ <span className="tabular-nums">{activeUserCount}</span> จาก{' '}
            <span className="tabular-nums">{users.length}</span> คน
          </Badge>
        }
      >
        {usersError && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
            <span>ไม่สามารถโหลดรายชื่อทีมงานได้: {usersError}</span>
          </div>
        )}

        {usersLoading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>กำลังโหลดรายชื่อทีมงาน...</span>
          </div>
        ) : users.length === 0 ? (
          <EmptyState
            icon={<Users className="h-5 w-5" />}
            title="ไม่พบรายชื่อผู้ใช้งาน"
            description="เพิ่มผู้ใช้งานในตาราง users ของฐานข้อมูล D1"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr>
                  <th className="wb-th">ชื่อผู้ใช้งาน</th>
                  <th className="wb-th">อีเมล</th>
                  <th className="wb-th">บทบาท</th>
                  <th className="wb-th">สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id} className="transition-colors hover:bg-slate-50/80">
                    <td className="wb-td font-medium text-slate-900">
                      {user.display_name}
                    </td>
                    <td className="wb-td font-mono text-xs text-slate-600">
                      {user.email}
                    </td>
                    <td className="wb-td">
                      <Badge variant={user.role === 'owner' ? 'info' : 'neutral'}>
                        {user.role === 'owner' ? 'เจ้าของร้าน' : 'พนักงาน'}
                      </Badge>
                    </td>
                    <td className="wb-td">
                      <Badge
                        variant={user.status === 'active' ? 'success' : 'danger'}
                        dot
                      >
                        {user.status === 'active' ? 'ใช้งานอยู่' : 'ปิดใช้งาน'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50/80 px-3.5 py-2.5 text-xs text-slate-600">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
          <p>
            การเพิ่มหรือปิดสิทธิ์ผู้ใช้งานทำผ่านฐานข้อมูล{' '}
            <span className="font-semibold text-slate-800">Cloudflare D1</span> ควบคู่กับนโยบาย Cloudflare Access
            เมื่อเปลี่ยนสถานะเป็น <code className="font-mono text-slate-800">inactive</code> ระบบจะระงับสิทธิ์ทันที
          </p>
        </div>
      </Card>

      {/* Section 3: Sales Channels */}
      <Card
        title="ช่องทางขาย"
        subtitle="จัดการรายชื่อช่องทางขายที่ใช้บันทึกยอดและสรุปภาพรวม ลบได้เฉพาะช่องทางที่ยังไม่ถูกใช้งาน (ลายผ้าและสีมาตรฐานจัดการได้ที่หน้ารายการสินค้า)"
        headerBadge={
          <Badge variant="neutral">
            <span className="tabular-nums">{channels.length}</span> ช่องทาง
          </Badge>
        }
      >
        {refLoadError && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
            <span>ไม่สามารถโหลดรายชื่อช่องทางขายได้: {refLoadError}</span>
          </div>
        )}

        <ReferenceSection
          key="channels"
          items={channels}
          loading={refLoading}
          entityLabel="ช่องทางขาย"
          placeholder="เพิ่มช่องทางขาย เช่น Lazada, Line, หน้าร้าน..."
          addButtonLabel="เพิ่มช่องทาง"
          emptyTitle="ยังไม่มีช่องทางขาย"
          emptyDescription="เพิ่มช่องทางขายด้านบนเพื่อใช้ในการบันทึกยอดขายและสรุปภาพรวม"
          icon={<Store className="h-4 w-4" />}
          onAdd={handleAddChannel}
          onDelete={handleDeleteChannel}
        />
      </Card>
    </div>
  );
}
