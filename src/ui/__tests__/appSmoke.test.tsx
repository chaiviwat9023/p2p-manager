import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { useLiveRefresh } from '../hooks/useLiveRefresh';
import { CatalogPage } from '../pages/CatalogPage';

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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createDefaultApiFetch(
  overrides?: (url: string, init?: RequestInit) => Response | null,
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const custom = overrides?.(url, init);
    if (custom) {
      return custom;
    }

    if (url === '/api/me') {
      return jsonResponse({
        user: {
          id: 1,
          email: 'owner@example.com',
          display_name: 'Owner Test',
          role: 'owner',
          status: 'active',
        },
      });
    }
    if (url === '/api/users') {
      return jsonResponse({
        users: [
          {
            id: 1,
            email: 'owner@example.com',
            display_name: 'Owner Test',
            role: 'owner',
            status: 'active',
            created_at: '2026-05-01T00:00:00Z',
            updated_at: '2026-05-01T00:00:00Z',
          },
        ],
      });
    }
    if (url === '/api/reference/channels') {
      return jsonResponse({ channels: ['Facebook', 'Shopee', 'TikTok'] });
    }
    if (url === '/api/reference/patterns') {
      return jsonResponse({ patterns: ['(none)', 'ช้าง'] });
    }
    if (url === '/api/reference/colors') {
      return jsonResponse({ colors: ['ขาว', 'ดำ'] });
    }
    if (url.startsWith('/api/dashboard')) {
      return jsonResponse({
        net_units_sold: 0,
        total_cogs: 0,
        total_estimated_revenue: 0,
        unresolved_cost_lines: 0,
        by_period: [],
        by_product: [],
        by_channel: [],
      });
    }
    if (url.startsWith('/api/products')) {
      return jsonResponse({ products: [] });
    }
    if (url.startsWith('/api/stock-skus')) {
      return jsonResponse({ skus: [] });
    }
    if (url === '/api/stock/current') {
      return jsonResponse({ items: [] });
    }
    if (url.startsWith('/api/stock/movements')) {
      return jsonResponse({ movements: [] });
    }
    if (url === '/api/imports/batches') {
      return jsonResponse({ batches: [] });
    }
    if (url.startsWith('/api/attention')) {
      return jsonResponse({ lines: [] });
    }
    if (url === '/api/aliases') {
      return jsonResponse({ aliases: [] });
    }

    return jsonResponse({ code: 'NOT_FOUND', error: `Unhandled ${url}` }, 404);
  }) as typeof fetch;
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('App & Cloud UI smoke tests', () => {
  const originalFetch = globalThis.fetch;
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.ResizeObserver = ResizeObserverStub;
    globalThis.fetch = createDefaultApiFetch();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('mounts App with /api/me user badge, renders all 6 Thai nav items, and switches across all cloud pages', async () => {
    await act(async () => {
      root.render(<App />);
    });
    await flushEffects();

    expect(container.textContent).toContain('Owner Test');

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

    // 1. DashboardPage
    expect(mainText()).toContain('ภาพรวมยอดขายและต้นทุน');
    expect(mainText()).toContain('รายวัน');
    expect(mainText()).toContain('รายสัปดาห์');
    expect(mainText()).toContain('รายเดือน');

    // 2. CatalogPage + Attributes sub-tab
    await clickNavTab('รายการสินค้า');
    expect(mainText()).toContain('รายการสินค้า');
    expect(mainText()).toContain('เพิ่มสินค้าใหม่');
    await clickMainButton('ลายผ้าและสีมาตรฐาน');
    expect(mainText()).toContain('ลายผ้า');
    expect(mainText()).toContain('สีมาตรฐาน');

    // 3. StockPage
    await clickNavTab('สต็อกสินค้า');
    expect(mainText()).toContain('ตั้งยอดนับจริง (ยกมา)');
    expect(mainText()).toContain('บันทึกความเคลื่อนไหว');

    // 4. ImportPage
    await clickNavTab('นำเข้าไฟล์ขาย');
    expect(mainText()).toContain('นำเข้าไฟล์ยอดขาย Shopee / TikTok');
    expect(mainText()).toContain('ตัดสต็อกอัตโนมัติจากยอดขายนี้');

    // 5. AttentionPage + Aliases sub-tab (no manual re-resolve button)
    await clickNavTab('รายการรอตรวจสอบ');
    expect(mainText()).toContain('รายการรอตรวจสอบ');
    expect(mainText()).not.toContain('จับคู่ใหม่อัตโนมัติ');
    await clickMainButton('กฎจับคู่ SKU ที่จำไว้');
    expect(mainText()).toContain('กฎจับคู่ SKU ที่จำไว้');

    // 6. SettingsBackupPage (Cloud JSON Export + Active Team + Channels only)
    await clickNavTab('ตั้งค่าและสำรองข้อมูล');
    expect(mainText()).toContain('ส่งออกไฟล์ JSON');
    expect(mainText()).toContain('Owner Test');
    expect(mainText()).toContain('owner@example.com');
    expect(mainText()).toContain('ช่องทางขาย');
    expect(mainText()).not.toContain('เพิ่มลายผ้า');
    expect(mainText()).not.toContain('เพิ่มสี');
  });

  it('pauses useLiveRefresh polling and focus refetches while a modal is open (isPaused = true)', async () => {
    vi.useFakeTimers();
    const onRefresh = vi.fn();

    function TestHarness({ isPaused }: { isPaused: boolean }) {
      useLiveRefresh({ onRefresh, isPaused, intervalMs: 30_000 });
      return <div>{isPaused ? 'paused' : 'active'}</div>;
    }

    await act(async () => {
      root.render(<TestHarness isPaused={false} />);
    });

    // Focus triggers refresh when active
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // 30s interval triggers refresh when active
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);

    // Pause (modal open): neither focus nor interval should fire
    await act(async () => {
      root.render(<TestHarness isPaused={true} />);
    });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(90_000);
      await Promise.resolve();
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);

    // Resume (modal closed): interval fires again
    await act(async () => {
      root.render(<TestHarness isPaused={false} />);
    });
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(onRefresh).toHaveBeenCalledTimes(3);
  });

  it('renders an inline 409 VERSION_CONFLICT banner naming updatedByName with Reload Latest on CatalogPage', async () => {
    const existingProduct = {
      id: 1,
      product_code: '3941',
      pattern: 'ช้าง',
      name: 'กางเกงช้าง',
      unit_cost: 80,
      sale_price: 199,
      status: 'active' as const,
      note: '',
      version: 3,
      created_by: 1,
      updated_by: 1,
      created_at: '2026-05-01T00:00:00Z',
      updated_at: '2026-05-01T00:00:00Z',
    };
    const serverLatestProduct = {
      ...existingProduct,
      unit_cost: 95,
      version: 4,
      updated_by: 2,
    };

    globalThis.fetch = createDefaultApiFetch((url, init) => {
      if (url.startsWith('/api/products') && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ products: [existingProduct] });
      }
      if (url === '/api/products/1' && init?.method === 'PATCH') {
        return jsonResponse(
          {
            code: 'VERSION_CONFLICT',
            error: 'Record was modified by another user.',
            latest: serverLatestProduct,
            updatedByName: 'Somchai Staff',
          },
          409,
        );
      }
      return null;
    });

    await act(async () => {
      root.render(<CatalogPage />);
    });
    await flushEffects();

    // Open Edit modal for product 3941
    const editBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.includes('แก้ไข'),
    );
    expect(editBtn).toBeDefined();
    await act(async () => {
      editBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flushEffects();

    // Submit the product form to trigger 409 VERSION_CONFLICT
    const form = container.querySelector('form');
    expect(form).not.toBeNull();
    await act(async () => {
      form!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
    await flushEffects();

    // Conflict banner names updatedByName and shows Thai reload button
    expect(container.textContent).toContain('Somchai Staff');
    const reloadBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.includes('โหลดข้อมูลล่าสุด'),
    );
    expect(reloadBtn).toBeDefined();
  });

  it('displays session-expired prompt with reload action when an API request receives opaqueredirect', async () => {
    globalThis.fetch = vi.fn(async () => {
      return {
        type: 'opaqueredirect',
        status: 0,
        ok: false,
      } as unknown as Response;
    }) as typeof fetch;

    await act(async () => {
      root.render(<App />);
    });
    await flushEffects();

    expect(container.textContent).toContain('โหลดหน้าใหม่เพื่อเข้าสู่ระบบ');
  });
});
