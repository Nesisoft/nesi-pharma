import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// The common components pull in the theme store, which reads matchMedia at import time
vi.hoisted(() => {
  window.matchMedia ??= (query) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
});

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('@/api/client', () => ({ default: api, api }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'u1' }, organizationId: 'o1', hasPermission: () => true }),
}));
vi.mock('@/hooks/useFeatures', () => ({
  useFeatures: () => ({ hasCashReconciliation: false, hasNotifications: false, refreshFeatures: vi.fn() }),
}));
vi.mock('@/hooks/useElectron', () => ({ isElectron: () => false }));
vi.mock('@/services/receipt', () => ({
  getAvailablePrinters: vi.fn(),
  getReceiptPrinterSettings: () => ({ printerName: '', paperWidth: '80mm' }),
  escapeHtml: (text) => text,
  RECEIPT_PRINTER_KEY: 'receipt_printer',
  RECEIPT_PAPER_WIDTH_KEY: 'receipt_paper_width',
  RECEIPT_PAPER_WIDTHS: [],
}));
vi.mock('@/services/notifications', () => ({
  getNotificationSettings: () => ({ enabled: true }),
  updateNotificationSettings: vi.fn(),
  requestNotificationPermission: vi.fn(),
}));
vi.mock('@/components/backup/BackupSettings', () => ({ default: () => null }));
const license = vi.hoisted(() => ({ current: null }));
vi.mock('@/services/license', () => ({
  getCurrentLicense: vi.fn(async () => license.current),
  getLicenseHistory: vi.fn(async () => []),
  applyFreePlanIfUnlicensed: vi.fn(async () => false),
  activateLicense: vi.fn(),
  deactivateLicense: vi.fn(),
  verifyLicenseKey: vi.fn(),
  checkServerConnection: vi.fn(),
}));
const plans = vi.hoisted(() => ({ comparison: null }));
vi.mock('@/hooks/usePlanComparison', () => ({
  usePlanComparison: () => ({ comparison: plans.comparison, refreshing: false, refresh: vi.fn(async () => null) }),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import toast from 'react-hot-toast';
import { getCurrentLicense } from '@/services/license';
import { Settings } from '../Settings';
import { clearFeatureCache } from '@/config/features';
import { normalizePlans } from '@/services/plans';

// The local backend's system_settings, as { key: { value, type } }
let settings;

function useBackend(initial) {
  settings = initial;
  const shown = (setting) => (setting.type === 'json' ? JSON.parse(setting.value) : setting.value);
  api.get.mockImplementation(async (path) => {
    if (path === '/organizations/current') return { success: true, data: { name: 'Test Pharmacy', subscription_tier: 'basic' } };
    if (path === '/system-settings') {
      return {
        success: true,
        data: Object.entries(settings).map(([key, setting]) => ({ setting_key: key, setting_value: shown(setting), setting_type: setting.type })),
      };
    }
    if (path.startsWith('/system-settings/')) {
      const key = path.split('/').pop();
      return { success: true, data: settings[key] ? { setting_key: key, setting_value: shown(settings[key]) } : null };
    }
    return { success: true, data: null };
  });
  api.post.mockImplementation(async (path, body) => {
    if (path === '/system-settings') {
      const value = body.setting_value;
      settings[body.setting_key] = { value: typeof value === 'object' ? JSON.stringify(value) : value, type: body.setting_type || 'string' };
    }
    return { success: true, data: {} };
  });
}

const json = (value) => ({ value: JSON.stringify(value), type: 'json' });
const savedFeatures = () => JSON.parse(settings.feature_config.value);

function renderTab(tab) {
  return render(
    <MemoryRouter initialEntries={[`/settings?tab=${tab}`]}>
      <Settings />
    </MemoryRouter>
  );
}

describe('Settings', () => {
  beforeEach(() => {
    clearFeatureCache();
    api.get.mockReset();
    api.post.mockReset();
    toast.success.mockReset();
    license.current = { active: false, tier: 'basic', planCode: 'basic', tierName: 'Basic (Free)', features: {}, limits: { users: 1, branches: 1, products: 500 } };
    plans.comparison = { plans: [], groups: [], source: 'server' };
  });

  it('saves only the System tab\'s own settings, never a stale copy of the features', async () => {
    useBackend({
      receipt_footer: { value: 'Thank you', type: 'string' },
      feature_config: json({ customers: false, lowStockAlerts: false }),
      backup_note: { value: 'kept', type: 'string' },
    });
    renderTab('system');
    await screen.findByDisplayValue('Thank you');

    // The free plan changes the features while the page is open
    settings.feature_config = json({ customers: false, lowStockAlerts: true });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    const written = api.post.mock.calls.map(([, body]) => body.setting_key);
    expect(written.sort()).toEqual(
      ['currency', 'expiry_alert_days', 'low_stock_threshold', 'receipt_footer', 'receipt_header', 'require_cash_session', 'tax_rate']
    );
    expect(savedFeatures().lowStockAlerts).toBe(true);
    expect(settings.feature_config.type).toBe('json');
  });

  it('saves only the switches changed on the Features tab, over the latest saved features', async () => {
    license.current.features = { customers: true, barcodeScanning: true, lowStockAlerts: true };
    useBackend({ feature_config: json({ customers: false, barcodeScanning: false, lowStockAlerts: false }) });
    renderTab('features');
    const customers = await screen.findByRole('checkbox', { name: 'Customer Management' });
    await waitFor(() => expect(customers).toBeEnabled());

    // The free plan changes other features while the page is open
    settings.feature_config = json({ customers: false, barcodeScanning: true, lowStockAlerts: true });
    fireEvent.click(customers);
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    expect(savedFeatures()).toEqual({ customers: true, barcodeScanning: true, lowStockAlerts: true });
  });

  it('locks the Features switches the licence\'s plan doesn\'t include, and names the plan', async () => {
    license.current = {
      active: true,
      tier: 'basic',
      planCode: 'gold_tier',
      tierName: 'Gold',
      features: { customers: true, prescriptions: true, suppliers: true, barcodeScanning: true, advancedReporting: false },
      limits: { users: 10, branches: 3, products: -1 },
    };
    useBackend({ feature_config: json({}) });
    renderTab('features');

    const customers = await screen.findByRole('checkbox', { name: 'Customer Management' });
    await waitFor(() => expect(customers).toBeEnabled());
    expect(screen.getByRole('checkbox', { name: 'Advanced Reporting' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Audit Logging' })).toBeDisabled();
    expect(screen.getAllByText('Not in your plan')).toHaveLength(2);
    expect(screen.getByText('Gold')).toBeInTheDocument();
  });

  it('lets a PC without a licence switch on only what the free plan includes', async () => {
    license.current.features = { barcodeScanning: true };
    useBackend({ feature_config: json({}) });
    renderTab('features');

    const barcode = await screen.findByRole('checkbox', { name: 'Barcode Scanning' });
    await waitFor(() => expect(barcode).toBeEnabled());
    expect(screen.getByRole('checkbox', { name: 'Customer Management' })).toBeDisabled();
    expect(screen.getByText('Basic (Free)')).toBeInTheDocument();
  });

  it('lets a feature switched on outside the plan be switched off, but not back on', async () => {
    useBackend({ feature_config: json({ customers: true }) });
    renderTab('features');
    const customers = await screen.findByRole('checkbox', { name: 'Customer Management' });
    await waitFor(() => expect(screen.getAllByText('Not in your plan').length).toBeGreaterThan(0));
    expect(customers).toBeChecked();
    expect(customers).toBeEnabled();

    fireEvent.click(customers);
    expect(customers).not.toBeChecked();
    expect(customers).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    expect(savedFeatures().customers).toBe(false);
  });

  it('keeps every switch that is off locked until the licence has loaded', async () => {
    getCurrentLicense.mockImplementationOnce(() => new Promise(() => {}));
    useBackend({ feature_config: json({ customers: true }) });
    renderTab('features');

    const customers = await screen.findByRole('checkbox', { name: 'Customer Management' });
    await waitFor(() => expect(customers).toBeChecked());
    // Off and not known to be in the plan: locked; on: can still be switched off
    expect(screen.getByRole('checkbox', { name: 'Prescription Management' })).toBeDisabled();
    expect(customers).toBeEnabled();
    expect(screen.queryByText('Not in your plan')).not.toBeInTheDocument();
  });

  it('marks the current plan by the licence\'s real plan on the License tab', async () => {
    useBackend({});
    license.current = { active: true, tier: 'basic', planCode: 'gold_tier', tierName: 'Gold', features: {}, limits: { users: 10, branches: 3, products: -1 } };
    plans.comparison = {
      ...normalizePlans({
        plans: [
          { code: 'BASIC', name: 'Basic', limits: {}, features: {} },
          { code: 'GOLD_TIER', name: 'Gold', limits: {}, features: {} },
        ],
        features: [],
      }),
      source: 'server',
    };

    renderTab('license');

    await waitFor(() => expect(screen.getByTestId('plan-gold_tier')).toHaveTextContent('Current Plan'));
    expect(screen.getByTestId('plan-basic')).not.toHaveTextContent('Current Plan');
  });
});
