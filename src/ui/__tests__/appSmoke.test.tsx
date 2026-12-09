import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() =>
  vi.fn(async (cmd: string, args?: { sql?: string }) => {
    if (cmd === 'get_app_data_dir') {
      return '/mock/app-data';
    }
    if (cmd === 'db_select') {
      const sql = args?.sql ?? '';
      if (sql.includes('FROM channels')) {
        return [{ name: 'Facebook' }, { name: 'Shopee' }, { name: 'TikTok' }];
      }
      if (sql.includes('FROM patterns')) {
        return [{ name: '(none)' }, { name: 'ช้าง' }];
      }
      if (sql.includes('FROM colors')) {
        return [{ name: 'ขาว' }, { name: 'ดำ' }];
      }
      return [];
    }
    if (cmd === 'db_execute') {
      return { rows_affected: 0, last_insert_rowid: 0 };
    }
    return [];
  }),
);

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (filePath: string) => `asset://localhost/${filePath}`,
  isTauri: () => false,
}));

import { App } from '../../App';

const NAV_LABELS = [
  'ภาพรวมยอดขายและต้นทุน',
  'รายการสินค้า',
  'สต็อกสินค้า',
  'นำเข้าไฟล์ขาย',
  'รายการรอตรวจสอบ',
  'ตั้งค่าและสำรองข้อมูล',
] as const;

class ResizeObserverStub implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('App UI smoke test', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.ResizeObserver = ResizeObserverStub;
    invokeMock.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('mounts, renders all 6 v2 Thai navigation items, and switches between all pages and sub-tabs cleanly', async () => {
    await act(async () => {
      root.render(<App />);
    });
    await flushEffects();

    const nav = container.querySelector('nav[aria-label="Main navigation"]');
    expect(nav).not.toBeNull();

    for (const label of NAV_LABELS) {
      expect(nav?.textContent).toContain(label);
    }

    const clickNavTab = async (label: string) => {
      const buttons = Array.from(
        container.querySelectorAll('nav[aria-label="Main navigation"] button'),
      );
      const target = buttons.find((btn) => btn.textContent?.includes(label));
      expect(target).toBeDefined();
      await act(async () => {
        target?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await flushEffects();
    };

    const clickMainButton = async (label: string) => {
      const buttons = Array.from(container.querySelectorAll('main button'));
      const target = buttons.find((btn) => btn.textContent?.includes(label));
      expect(target).toBeDefined();
      await act(async () => {
        target?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      await flushEffects();
    };

    const mainText = () => container.querySelector('main')?.textContent ?? '';

    // 1. Default tab: DashboardPage (v2 daily/weekly/monthly analytics)
    expect(mainText()).toContain('ภาพรวมยอดขายและต้นทุน');
    expect(mainText()).toContain('รายวัน');
    expect(mainText()).toContain('รายสัปดาห์');
    expect(mainText()).toContain('รายเดือน');
    expect(mainText()).toContain('Estimated Revenue');

    // 2. CatalogPage (v2 Catalog + Attributes sub-tab)
    await clickNavTab('รายการสินค้า');
    expect(mainText()).toContain('รายการสินค้า');
    expect(mainText()).toContain('เพิ่มสินค้าใหม่');
    expect(mainText()).toContain('ลายผ้าและสีมาตรฐาน');
    await clickMainButton('ลายผ้าและสีมาตรฐาน');
    expect(mainText()).toContain('ลายผ้า');
    expect(mainText()).toContain('สีมาตรฐาน');

    // 3. StockPage (v2 Grouped/Flat Stock + Opening Balance / Movement split)
    await clickNavTab('สต็อกสินค้า');
    expect(mainText()).toContain('ตั้งยอดนับจริง (ยกมา)');
    expect(mainText()).toContain('บันทึกความเคลื่อนไหว');
    expect(mainText()).toContain('จัดกลุ่มตามสินค้า');
    expect(mainText()).toContain('แสดงรายสีทั้งหมด');

    // 4. ImportPage (v2 2-step workflow)
    await clickNavTab('นำเข้าไฟล์ขาย');
    expect(mainText()).toContain('นำเข้าไฟล์ยอดขาย Shopee / TikTok');
    expect(mainText()).toContain('ตัดสต็อกอัตโนมัติจากยอดขายนี้');
    expect(mainText()).toContain('ขั้นตอนที่ 1');

    // 5. AttentionPage (v2 Queue + Saved SKU Aliases sub-tab)
    await clickNavTab('รายการรอตรวจสอบ');
    expect(mainText()).toContain('รายการรอตรวจสอบ (Needs Attention)');
    expect(mainText()).toContain('SKU ไม่ตรงมาตรฐาน');
    expect(mainText()).toContain('ยังไม่ตั้งต้นทุน');
    expect(mainText()).toContain('กฎ SKU Alias ที่จำไว้');

    await clickMainButton('กฎ SKU Alias ที่จำไว้');
    expect(mainText()).toContain('กฎ SKU Alias ที่จำไว้ (Saved SKU Aliases)');
    expect(mainText()).toContain('ยังไม่มีกฎ SKU Alias ที่บันทึกไว้');

    // 6. SettingsBackupPage (v2 Backup .zip + Channels only)
    await clickNavTab('ตั้งค่าและสำรองข้อมูล');
    expect(mainText()).toContain('ตั้งค่าและสำรองข้อมูล');
    expect(mainText()).toContain('สำรองข้อมูล (.zip)');
    expect(mainText()).toContain('กู้คืนข้อมูลจาก (.zip)');
    expect(mainText()).toContain('ช่องทางขาย');
  });
});
