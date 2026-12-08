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
const auth = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'u1' }, organizationId: 'o1', hasPermission: () => true, isAdmin: auth.isAdmin }),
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
vi.mock('@/components/features/NotificationSettings', () => ({ NotificationSettings: () => null }));
vi.mock('@/components/backup/BackupSettings', () => ({ default: () => null }));
// The shop network (LAN): the main PC shares, a PC using it shows the connection
const pcRole = vi.hoisted(() => ({ till: false }));
vi.mock('@/services/mainPc', () => ({ isTill: () => pcRole.till }));
vi.mock('@/components/network/NetworkSettings', () => ({ default: () => <p>Sharing with the other PCs</p> }));
vi.mock('@/components/network/TillConnectionSettings', () => ({ default: () => <p>Connected to the main PC</p> }));
// The app on the cloud: the licence, backups and the shop network are the main PC's
const place = vi.hoisted(() => ({ cloud: false }));
vi.mock('@/api/cloud', () => ({ isCloud: () => place.cloud }));
const license = vi.hoisted(() => ({ current: null, usage: null }));
vi.mock('@/services/license', async () => {
  const actual = await vi.importActual('@/services/license');
  return {
    getCurrentLicense: vi.fn(async () => license.current),
    getLicenseHistory: vi.fn(async () => []),
    getPlanUsage: vi.fn(async () => license.usage),
    activateLicense: vi.fn(),
    deactivateLicense: vi.fn(),
    verifyLicenseKey: vi.fn(),
    checkServerConnection: vi.fn(),
    runLicenceCheck: vi.fn(),
    // The real warnings, so the page shows what a pharmacist would read
    licenceWarnings: actual.licenceWarnings,
    LICENCE_CHECKED_EVENT: actual.LICENCE_CHECKED_EVENT,
  };
});
const plans = vi.hoisted(() => ({ comparison: null }));
vi.mock('@/hooks/usePlanComparison', () => ({
  usePlanComparison: () => ({ comparison: plans.comparison, refreshing: false, refresh: vi.fn(async () => null) }),
}));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import toast from 'react-hot-toast';
import {
  getCurrentLicense,
  runLicenceCheck,
  verifyLicenseKey,
  checkServerConnection,
  LICENCE_CHECKED_EVENT,
} from '@/services/license';
import { Settings } from '../Settings';
import { clearFeatureCache, SWITCHABLE_FEATURE_KEYS, featureLabel } from '@/config/features';
import { builtinComparison, normalizePlans } from '@/services/plans';
import { builtinPlan } from '@/config/builtinPlans';
import { clearPlanEntitlement } from '@/services/upgradeHints';
import { SETTINGS_CHANGED_EVENT } from '@/services/runtimeSettings';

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
    if (path === '/licenses/features') {
      return { success: true, data: { features: settings.feature_config ? shown(settings.feature_config) : null } };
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
    toast.error.mockReset();
    auth.isAdmin = true;
    pcRole.till = false;
    place.cloud = false;
    license.current = { active: false, tier: 'basic', planCode: 'basic', tierName: 'Basic (Free)', features: {}, limits: { users: 1, branches: 1, products: 500 } };
    plans.comparison = { plans: [], groups: [], source: 'server' };
  });

  it('shares with the other PCs on the main PC, and has its backups there', async () => {
    useBackend({});
    renderTab('network');
    expect(await screen.findByText('Sharing with the other PCs')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Other PCs \(LAN\)/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Backup & Restore/ })).toBeInTheDocument();
  });

  it('on a PC using the main PC\'s data: shows the connection, and leaves the backups and the licence to the main PC', async () => {
    useBackend({});
    pcRole.till = true;
    renderTab('network');
    expect(await screen.findByText('Connected to the main PC')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Main PC \(LAN\)/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Backup & Restore/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /License/ }));
    expect(await screen.findByText(/Activate, change or deactivate the licence in Settings > License on the main PC/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check Server' })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('XXXX-XXXX-XXXX-XXXX-XXXX')).not.toBeInTheDocument();
  });

  it("on a PC that joined the cloud and can't reach it: the pharmacy's details and settings say why and can't be saved", async () => {
    useBackend({ receipt_footer: { value: 'Thank you', type: 'string' } });
    const backend = api.get.getMockImplementation();
    const message = "This PC can't reach the cloud at the moment.";
    api.get.mockImplementation(async (path) =>
      path === '/cloud/lock' ? { success: true, data: { throughCloud: true, locked: true, code: 'CLOUD_UNREACHABLE', message } } : backend(path)
    );
    renderTab('pharmacy');
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /System/ }));
    await screen.findByDisplayValue('Thank you');
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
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
      ['blind_cash_count', 'cash_variance_tolerance', 'currency', 'discount_approval_percent', 'expiry_alert_days', 'low_stock_threshold', 'receipt_footer', 'receipt_header', 'refund_approval_amount', 'require_cash_session', 'tax_rate']
    );
    expect(savedFeatures().lowStockAlerts).toBe(true);
    expect(settings.feature_config.type).toBe('json');
  });

  it('tells the till and receipts to read the settings again after the System tab is saved', async () => {
    useBackend({ receipt_footer: { value: 'Thank you', type: 'string' } });
    const changed = vi.fn();
    window.addEventListener(SETTINGS_CHANGED_EVENT, changed);
    try {
      renderTab('system');
      await screen.findByDisplayValue('Thank you');
      fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      expect(changed).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(SETTINGS_CHANGED_EVENT, changed);
    }
  });

  it('saves the tax number (TIN) typed in Pharmacy Info, which receipts print', async () => {
    useBackend({});
    api.put.mockResolvedValue({ success: true, data: {} });
    const changed = vi.fn();
    window.addEventListener(SETTINGS_CHANGED_EVENT, changed);
    try {
      renderTab('pharmacy');
      await screen.findByDisplayValue('Test Pharmacy');
      const tin = document.querySelector('input[name="tax_number"]');
      fireEvent.change(tin, { target: { value: 'C0001234567' } });
      fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

      await waitFor(() => expect(toast.success).toHaveBeenCalled());
      expect(api.put).toHaveBeenCalledWith('/organizations/current', expect.objectContaining({ tax_number: 'C0001234567' }));
      expect(changed).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(SETTINGS_CHANGED_EVENT, changed);
    }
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

  it('locks the switches outside the free plan while licence enforcement has the pharmacy on it, and says why', async () => {
    license.current = {
      active: true,
      licensed: true,
      tier: 'basic',
      planCode: 'gold_tier',
      tierName: 'Gold',
      downgraded: true,
      onFreePlan: true,
      enforcement: { state: 'downgraded', kind: 'revoked', since: '2026-11-10T22:00:00.000Z', downgradeOn: null },
      // The backend's entitlement: the free plan, plus backups that were on
      features: { stockAdjustments: true, backupRestore: true },
      featuresKnown: true,
      limits: { users: 1, branches: 1, products: 50 },
    };
    useBackend({ feature_config: json({ stockAdjustments: true, backupRestore: true }) });
    renderTab('features');

    const customers = await screen.findByRole('checkbox', { name: 'Customer Management' });
    await waitFor(() => expect(screen.getAllByText('Off while on the free plan').length).toBeGreaterThan(0));
    expect(customers).toBeDisabled();
    expect(screen.queryByText('Not in your plan')).not.toBeInTheDocument();
    expect(screen.getByText('On the free plan')).toBeInTheDocument();
    expect(screen.getByText(/The licence server keeps refusing this licence/)).toBeInTheDocument();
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

  it('shows how many users, branches and products are in use under the plan\'s limits', async () => {
    useBackend({});
    license.current = { active: true, tier: 'basic', planCode: 'gold_tier', tierName: 'Gold', features: {}, limits: { users: 10, branches: 3, products: -1 } };
    license.usage = { planCode: 'gold_tier', users: { used: 4, limit: 4 }, branches: { used: 1, limit: 3 }, products: { used: 1250, limit: -1 } };

    renderTab('license');

    await waitFor(() => expect(screen.getByTestId('plan-usage-users')).toHaveTextContent('4 in use: limit reached'));
    expect(screen.getByTestId('plan-usage-branches')).toHaveTextContent('1 in use');
    expect(screen.getByTestId('plan-usage-branches')).not.toHaveTextContent('limit reached');
    expect(screen.getByTestId('plan-usage-products')).toHaveTextContent('1,250 in use');
    // The limits shown are the backend's (the signed plan's): 4 users, not the 10 stored
    expect(screen.getByTestId('plan-usage-users').parentElement).toHaveTextContent(/^4Users/);
    license.usage = null;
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

  describe('plan names come from the plans list', () => {
    beforeEach(() => {
      clearPlanEntitlement();
    });

    it('says which plan includes each feature the licence\'s plan doesn\'t', async () => {
      license.current = {
        active: true,
        tier: 'standard',
        planCode: 'standard',
        tierName: 'Standard',
        features: builtinPlan('STANDARD').features,
        featuresKnown: true,
        limits: { users: 3, branches: 1, products: 5000 },
      };
      plans.comparison = builtinComparison();
      useBackend({ feature_config: json(builtinPlan('STANDARD').features) });
      renderTab('features');

      // As recorded, Standard has none of customers, prescriptions, advanced
      // reporting, the audit log and suppliers, all in Professional (suppliers
      // since 2026-12-02; Enterprise adds nothing this app has)
      await waitFor(() => expect(screen.getAllByText('In the Professional plan')).toHaveLength(5));
      expect(screen.queryByText('In the Enterprise plan')).not.toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Advanced Reporting' })).toBeDisabled();
      expect(screen.queryByText('Not in your plan')).not.toBeInTheDocument();
    });

    it('names no plan for a licence whose own features are not known (a custom plan this PC has never seen)', async () => {
      license.current = {
        active: true,
        tier: 'basic',
        planCode: 'gold_tier',
        tierName: 'Gold',
        // Shown meanwhile: the built-in plan of its legacy tier
        features: builtinPlan('BASIC').features,
        featuresKnown: false,
        limits: { users: 10, branches: 3, products: -1 },
      };
      plans.comparison = builtinComparison();
      useBackend({ feature_config: json(builtinPlan('BASIC').features) });
      renderTab('features');

      await waitFor(() => expect(screen.getAllByText('Not in your plan').length).toBeGreaterThan(0));
      expect(screen.queryByText(/^In the .* plan$/)).not.toBeInTheDocument();
    });

    it('has a switch on the Features tab for every feature a message sends users there to switch on', async () => {
      useBackend({ feature_config: json({}) });
      renderTab('features');

      await screen.findByRole('checkbox', { name: 'Customer Management' });
      expect(screen.getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual(
        SWITCHABLE_FEATURE_KEYS.map(featureLabel)
      );
    });

    it('names the plan with Cash Reconciliation next to the locked cash session setting', async () => {
      license.current = { ...license.current, features: builtinPlan('BASIC').features, featuresKnown: true };
      useBackend({});
      renderTab('system');

      expect(
        await screen.findByText('Needs Cash Reconciliation. Cash Reconciliation is included in the Standard plan.')
      ).toBeInTheDocument();
      expect(screen.getByText('Standard plan')).toBeInTheDocument();
      expect(screen.queryByText(/Standard\+|Standard tier and above/)).not.toBeInTheDocument();
    });

    it('names the free plan when deactivating the licence', async () => {
      useBackend({});
      license.current = {
        id: 'l1',
        active: true,
        licensed: true,
        status: 'active',
        tier: 'basic',
        planCode: 'gold_tier',
        tierName: 'Gold',
        licenseKey: 'GOLD-****-****-DDDD-EEEE',
        features: { customers: true },
        limits: { users: 10, branches: 3, products: -1 },
      };
      renderTab('license');

      fireEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));

      expect(
        await screen.findByText('This PC will go back to the free Basic plan, and the features that plan doesn\'t include will be switched off.')
      ).toBeInTheDocument();
      expect(screen.queryByText(/Basic \(free\) tier/)).not.toBeInTheDocument();
    });
  });

  describe('License tab: the licence check', () => {
    const recently = () => new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    const goldLicence = (extra = {}) => ({
      id: 'l1',
      active: true,
      licensed: true,
      status: 'active',
      tier: 'basic',
      planCode: 'gold_tier',
      tierName: 'Gold',
      licenseKey: 'GOLD-****-****-DDDD-EEEE',
      activatedAt: '2026-10-01T08:00:00.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z',
      features: { customers: true },
      limits: { users: 10, branches: 3, products: -1 },
      lastCheckedAt: recently(),
      lastVerifiedAt: recently(),
      checkStatus: 'valid',
      checkError: null,
      ...extra,
    });

    it('shows when the licence was last checked and verified, and the server\'s answer', async () => {
      useBackend({});
      license.current = goldLicence();

      renderTab('license');

      const check = await screen.findByTestId('licence-check');
      expect(check).toHaveTextContent('Last checked:');
      expect(check).toHaveTextContent('Last verified by the licence server:');
      expect(check).toHaveTextContent("Licence server's answer: Valid");
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('warns, without switching anything off, when the server says the licence was revoked', async () => {
      useBackend({});
      license.current = goldLicence({ checkStatus: 'revoked' });

      renderTab('license');

      expect(await screen.findByText(/says this licence has been revoked/)).toBeInTheDocument();
      expect(screen.getByTestId('licence-check')).toHaveTextContent("Licence server's answer: Revoked");
      // Still shown as active (warn only)
      expect(screen.getByText('Active')).toBeInTheDocument();
    });

    it('counts down to the day features outside the free plan are switched off', async () => {
      useBackend({});
      const downgradeOn = new Date(Date.now() + 10 * 24 * 3600 * 1000 - 60 * 1000).toISOString();
      license.current = goldLicence({ checkStatus: 'revoked', enforcement: { state: 'warning', kind: 'revoked', since: recently(), downgradeOn } });

      renderTab('license');

      expect(await screen.findByTestId('licence-enforcement')).toHaveTextContent(
        `Features outside the free plan switch off on: ${new Date(downgradeOn).toLocaleDateString()}`
      );
      expect(screen.getByText(/Unless it is sorted out, features outside the free plan will be switched off on .+ \(in 10 days\)/)).toBeInTheDocument();
      expect(screen.getByText('Active')).toBeInTheDocument();
    });

    it('says the pharmacy is on the free plan once licence enforcement switched features off', async () => {
      useBackend({});
      const since = '2026-11-10T22:00:00.000Z';
      license.current = goldLicence({
        checkStatus: 'revoked',
        downgraded: true,
        onFreePlan: true,
        enforcement: { state: 'downgraded', kind: 'revoked', since, downgradeOn: null },
        features: { stockAdjustments: true, backupRestore: true },
        limits: { users: 1, branches: 1, products: 50 },
      });

      renderTab('license');

      expect(await screen.findByText(/On the free plan since .+: features outside it are switched off/)).toBeInTheDocument();
      expect(screen.getByTestId('licence-enforcement')).toHaveTextContent(`On the free plan since: ${new Date(since).toLocaleDateString()}`);
      expect(screen.getByText(/Features outside the free plan were switched off on .+\. Your data is kept and backups still run\./)).toBeInTheDocument();
      expect(screen.queryByText('Active')).not.toBeInTheDocument();
    });

    it('warns when the licence could not be verified for 30 days, and says the server was unreachable', async () => {
      useBackend({});
      license.current = goldLicence({ lastVerifiedAt: '2026-01-01T00:00:00.000Z', checkError: 'Could not reach the licence server (ENOTFOUND)' });

      renderTab('license');

      expect(await screen.findByText(/The licence server has not confirmed this licence since/)).toBeInTheDocument();
      expect(screen.getByTestId('licence-check')).toHaveTextContent('could not reach the licence server');
    });

    it('does not ask a PC that reached the server to connect to the internet', async () => {
      useBackend({});
      // Revoked a minute ago; last confirmed as valid months ago
      license.current = goldLicence({ checkStatus: 'revoked', lastVerifiedAt: '2026-01-01T00:00:00.000Z' });

      renderTab('license');

      expect(await screen.findByText(/says this licence has been revoked/)).toBeInTheDocument();
      expect(screen.queryByText(/internet/)).not.toBeInTheDocument();
    });

    it('lets an admin check the licence now', async () => {
      useBackend({});
      license.current = goldLicence();
      runLicenceCheck.mockResolvedValue({ result: { outcome: 'valid', changed: true }, licence: null, checking: false });

      renderTab('license');
      fireEvent.click(await screen.findByRole('button', { name: /check now/i }));

      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Licence checked: your plan was updated.'));
      expect(runLicenceCheck).toHaveBeenCalledWith(expect.objectContaining({ force: true }));
    });

    it('shows a licence check finished elsewhere (e.g. at sign-in)', async () => {
      useBackend({});
      license.current = goldLicence({ checkStatus: null, lastCheckedAt: null, lastVerifiedAt: null });
      renderTab('license');
      await screen.findByTestId('licence-check');

      license.current = goldLicence({ checkStatus: 'suspended' });
      window.dispatchEvent(new CustomEvent(LICENCE_CHECKED_EVENT, { detail: {} }));

      expect(await screen.findByText(/says this licence has been suspended/)).toBeInTheDocument();
    });

    it('shows an expired licence as expired, and lets an admin deactivate it', async () => {
      useBackend({});
      license.current = goldLicence({ active: false, isExpired: true, expiresAt: '2026-01-31T00:00:00.000Z' });

      renderTab('license');

      expect(await screen.findByText(/^Expired on/)).toBeInTheDocument();
      expect(screen.getByText(/This licence expired on/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
      expect(screen.queryByText('Free tier - No license')).not.toBeInTheDocument();
    });

    it("on the cloud: uses the main PC's licence, which the main PC activates and checks, and has no backups or shop network", async () => {
      place.cloud = true;
      useBackend({});
      const until = new Date(Date.now() + 40 * 24 * 3600 * 1000).toISOString();
      license.current = goldLicence({ trust: { state: 'signed', until } });

      renderTab('license');

      expect(await screen.findByTestId('licence-trust')).toHaveTextContent(`Counts on the cloud until: ${new Date(until).toLocaleDateString()}`);
      expect(screen.getByText(/On the cloud the pharmacy uses its main PC's licence and plan\. Activate, change or deactivate the licence in Settings > License on the main PC/)).toBeInTheDocument();
      expect(screen.getByText(/The main PC checks it with the licence server/)).toBeInTheDocument();
      expect(screen.getByText('Active')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /check now/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
      expect(screen.queryByPlaceholderText('XXXX-XXXX-XXXX-XXXX-XXXX')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Backup & Restore/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /\(LAN\)/ })).not.toBeInTheDocument();
    });

    it("on the cloud: says when the main PC's licence stopped counting there", async () => {
      place.cloud = true;
      useBackend({});
      license.current = goldLicence({ active: false, unconfirmed: true, onFreePlan: true, trust: { state: 'lease_ended', until: '2026-11-01T00:00:00.000Z' } });

      renderTab('license');

      expect(await screen.findByText("On the free plan on the cloud until it has the main PC's licence, confirmed by the licence server")).toBeInTheDocument();
      expect(screen.getByTestId('licence-trust')).toHaveTextContent('Counts on the cloud: no, its confirmation ran out on');
      expect(screen.getByText(/The main PC's licence was last confirmed on .+, so features outside the free plan are switched off on the cloud\./)).toBeInTheDocument();
    });

    it('opens no backups or shop network on the cloud, even from a link', async () => {
      place.cloud = true;
      useBackend({});

      renderTab('network');

      expect(await screen.findByRole('button', { name: /Pharmacy Info/ })).toBeInTheDocument();
      expect(screen.queryByText('Sharing with the other PCs')).not.toBeInTheDocument();
      expect(screen.queryByText('Connected to the main PC')).not.toBeInTheDocument();
    });

    it('lets other staff see the licence but not activate, deactivate or force a check', async () => {
      auth.isAdmin = false;
      useBackend({});
      license.current = goldLicence();

      renderTab('license');

      await screen.findByTestId('licence-check');
      expect(screen.getByText('Only an administrator can activate or deactivate the licence.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /check now/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /check server/i })).not.toBeInTheDocument();
    });

    it('shows a dash instead of crashing when the stored limits are incomplete', async () => {
      useBackend({});
      license.current = goldLicence({ limits: {} });

      renderTab('license');

      await screen.findByTestId('licence-check');
      expect(screen.getAllByText('–')).toHaveLength(3);
    });
  });

  describe('License tab: the Verify step', () => {
    async function verify(result) {
      checkServerConnection.mockResolvedValue({ connected: true });
      verifyLicenseKey.mockResolvedValue(result);
      renderTab('license');
      fireEvent.click(await screen.findByRole('button', { name: /check server/i }));
      fireEvent.change(await screen.findByPlaceholderText('XXXX-XXXX-XXXX-XXXX-XXXX'), { target: { value: 'BQ2W-ABCD-EFGH-JKLM-NPQR' } });
      fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    }

    it('shows a key the licence server refused as not valid, with no way to activate it', async () => {
      useBackend({});
      await verify({ valid: false, error: 'License has been revoked' });

      expect(await screen.findByText('Invalid License')).toBeInTheDocument();
      expect(screen.getByText('License has been revoked')).toBeInTheDocument();
      expect(screen.queryByText('Step 3: Activate License')).not.toBeInTheDocument();
    });

    it('says a key was only checked offline when the server was unavailable', async () => {
      useBackend({});
      await verify({ valid: true, tier: 'basic', tierName: 'Basic', offlineValidation: true });

      expect(await screen.findByText('License Format Valid (Offline)')).toBeInTheDocument();
      expect(screen.getByText('Step 3: Activate License')).toBeInTheDocument();
    });
  });
});
