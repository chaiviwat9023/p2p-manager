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
      return { rowsAffected: 0, lastInsertId: 0 };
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
  'รายการสินค้าและรูปภาพ',
  'สต็อกและความเคลื่อนไหว',
  'นำเข้าไฟล์ Shopee / TikTok',
  'รายการรอตรวจสอบ',
  'สำรองข้อมูลและการตั้งค่า',
] as const;

async function flushEffects() {
  await act(async () => {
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

  it('mounts, renders all 6 Thai navigation items, and switches between all tabs cleanly', async () => {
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

    const mainText = () => container.querySelector('main')?.textContent ?? '';

    // 1. Default tab: DashboardPage (UC-6)
    expect(mainText()).toContain('ภาพรวมยอดขายและต้นทุน');
    expect(mainText()).toContain('Estimated Revenue');
    expect(mainText()).toContain('Secondary metric');
    expect(mainText()).toContain('ยังไม่หักค่าธรรมเนียม');

    // 2. CatalogPage (UC-1)
    await clickNavTab('รายการสินค้าและรูปภาพ');
    expect(mainText()).toContain('รายการสินค้าและรูปภาพ');
    expect(mainText()).toContain('เพิ่มสินค้าใหม่');

    // 3. StockPage (UC-2 & UC-5)
    await clickNavTab('สต็อกและความเคลื่อนไหว');
    expect(mainText()).toContain('สต็อกและความเคลื่อนไหว');
    expect(mainText()).toContain('บันทึกความเคลื่อนไหว');

    // 4. ImportPage (UC-3)
    await clickNavTab('นำเข้าไฟล์ Shopee / TikTok');
    expect(mainText()).toContain('นำเข้าไฟล์ยอดขาย Shopee / TikTok');
    expect(mainText()).toContain('Zero Buyer PII');
    expect(mainText()).toContain('ตัดสต็อกอัตโนมัติจากยอดขายนี้');

    // 5. AttentionPage (UC-4)
    await clickNavTab('รายการรอตรวจสอบ');
    expect(mainText()).toContain('รายการรอตรวจสอบ (Needs Attention)');
    expect(mainText()).toContain('ไม่จัดเก็บและไม่แสดงข้อมูลผู้ซื้อ');

    // 6. SettingsBackupPage (UC-7)
    await clickNavTab('สำรองข้อมูลและการตั้งค่า');
    expect(mainText()).toContain('ตั้งค่าและสำรองข้อมูล');
    expect(mainText()).toContain('สำรองข้อมูล (.zip)');
    expect(mainText()).toContain('กู้คืนข้อมูลจาก (.zip)');
  });
});
